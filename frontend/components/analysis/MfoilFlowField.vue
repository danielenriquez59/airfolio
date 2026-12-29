<script setup lang="ts">
import type { MfoilFlow } from '~/utils/mfoil/index'
import { type FlowGrid, HOME, type TypedRange, colorRange, type flowField, viewAt } from '~/utils/mfoil/flowField'

const props = defineProps<{
  name: string
  flow: MfoilFlow
  mode: 'velocity' | 'pressure'
  range: TypedRange
  boundaryLayer: boolean
}>()

// Diverging around the freestream value: low, freestream, high
const RAMP = [[37, 99, 235], [241, 245, 249], [220, 38, 38]]
// Boundary-layer line: green-500 over a green-950 edge, which separates it from every color of the ramp
const LINE = [['#052e16', 3.5], ['#22c55e', 2]] as const

interface Layer { grid: FlowGrid; field: ReturnType<typeof flowField> }

const canvas = ref<HTMLCanvasElement | null>(null)
const failed = ref(false)
const view = shallowRef(HOME)
// The flow is kept with its fields, so the outline and label always belong to the map on screen.
// Layers: the HOME field, which sets the automatic colors, then the field of a zoomed view
const shown = shallowRef<{ flow: MfoilFlow; layers: Layer[] } | null>(null)

let worker: Worker | null = null
let job: { flow: MfoilFlow; grid: FlowGrid } | null = null
function compute() {
  // One field at a time: angles and views passed over while the worker is busy are skipped
  const flow = toRaw(props.flow)
  const current = shown.value?.flow === flow
  if (!worker || job || (current && shown.value!.layers.some(l => l.grid === view.value)))
    return
  job = { flow, grid: current ? view.value : HOME }
  worker.postMessage(job)
}
watch(() => props.flow, compute)
watchDebounced(view, compute, { debounce: 150 })

const maps = computed(() => (shown.value?.layers ?? []).map(({ grid, field: { u, w, mask } }) => {
  const v2 = u.map((ui, q) => ui * ui + w[q] * w[q])
  return { grid, mask, value: props.mode === 'velocity' ? v2.map(Math.sqrt) : v2.map(v => 1 - v) }
}))
const freestream = computed(() => (props.mode === 'velocity' ? 1 : 0))
const quantity = computed(() => (props.mode === 'velocity' ? '|V|/V∞' : 'Cp'))
const scale = computed(() => {
  if (!maps.value.length)
    return null
  const { value, mask } = maps.value[0]
  const auto = { min: Infinity, max: -Infinity }
  value.forEach((v, q) => {
    if (!mask[q]) {
      auto.min = Math.min(auto.min, v)
      auto.max = Math.max(auto.max, v)
    }
  })
  const { min, max } = colorRange(auto, props.range)
  // A typed range can leave the freestream out: the palest color is then the bound next to it
  return { min, max, mid: Math.min(Math.max(freestream.value, min), max) }
})
const gradient = computed(() => {
  if (!scale.value)
    return undefined
  const { min, max, mid } = scale.value
  const [low, pale, high] = RAMP.map(c => `rgb(${c.join(',')})`)
  return { background: `linear-gradient(to right, ${low}, ${pale} ${100 * (mid - min) / (max - min)}%, ${high})` }
})

function heatmap({ grid: { nx, nz }, value, mask }: typeof maps.value[number], { min, max, mid }: NonNullable<typeof scale.value>) {
  const image = new ImageData(nx, nz)
  for (let q = 0; q < nx * nz; q++) {
    let v = value[q]
    if (mask[q]) {
      // Interior nodes next to the surface take the outside values, so smoothing does not bleed across it
      let sum = 0
      let n = 0
      for (const k of [q - nx - 1, q - nx, q - nx + 1, q - 1, q + 1, q + nx - 1, q + nx, q + nx + 1]) {
        if (mask[k] === 0 && Math.abs(k % nx - q % nx) <= 1) { // not the other end of the next row
          sum += value[k]
          n++
        }
      }
      v = n ? sum / n : mid
    }
    const d = Math.min(Math.max(v, min), max) - mid
    const end = RAMP[d < 0 ? 0 : 2]
    const f = d ? d / ((d < 0 ? min : max) - mid) : 0
    RAMP[1].forEach((c, i) => image.data[4 * q + i] = c + f * (end[i] - c))
    image.data[4 * q + 3] = 255
  }
  const small = document.createElement('canvas')
  small.width = nx
  small.height = nz
  small.getContext('2d')!.putImageData(image, 0, 0)
  return small
}
const images = computed(() => maps.value.map(m => ({ grid: m.grid, image: heatmap(m, scale.value!) })))

function draw() {
  const ctx = canvas.value?.getContext('2d')
  if (!ctx || !shown.value)
    return
  const { xMin, xMax, zMin, zMax } = view.value
  const el = ctx.canvas
  const width = el.width = Math.round(el.clientWidth * window.devicePixelRatio)
  const height = el.height = Math.round(el.clientHeight * window.devicePixelRatio)
  const px = (x: number) => (x - xMin) / (xMax - xMin) * width
  const pz = (z: number) => (z - zMin) / (zMax - zMin) * height
  for (const { grid: g, image } of view.value === HOME ? images.value.slice(0, 1) : images.value) {
    // Grid nodes are pixel centres of the small image: crop half a pixel so the outer nodes land on the edges
    ctx.drawImage(image, 0.5, 0.5, g.nx - 1, g.nz - 1, px(g.xMin), pz(g.zMin), px(g.xMax) - px(g.xMin), pz(g.zMax) - pz(g.zMin))
  }

  const { x, z, dispX, dispZ } = shown.value.flow
  const trace = (xs: number[], zs: number[]) => {
    ctx.beginPath()
    xs.forEach((v, i) => ctx.lineTo(px(v), pz(zs[i])))
  }
  trace(x, z)
  ctx.fillStyle = chartColors.tick
  ctx.fill()
  if (!props.boundaryLayer)
    return
  trace(dispX, dispZ)
  ctx.setLineDash([7, 4].map(v => v * window.devicePixelRatio))
  for (const [color, lineWidth] of LINE) {
    ctx.strokeStyle = color
    ctx.lineWidth = lineWidth * window.devicePixelRatio
    ctx.stroke()
  }
}
watch([images, view, () => props.boundaryLayer], draw, { flush: 'post' })

// Cursor as fractions of the map, and the airfoil coordinates under it
function cursor(e: MouseEvent) {
  const { xMin, xMax, zMin, zMax } = view.value
  const fx = e.offsetX / canvas.value!.clientWidth
  const fz = e.offsetY / canvas.value!.clientHeight
  return { fx, fz, x: xMin + fx * (xMax - xMin), z: zMin + fz * (zMax - zMin), width: xMax - xMin }
}
function zoom(e: WheelEvent) {
  const { width, x, z, fx, fz } = cursor(e)
  view.value = viewAt(width * Math.exp(0.002 * e.deltaY), x, z, fx, fz)
}
let grabbed: { x: number; z: number } | null = null
function grab(e: PointerEvent) {
  if (e.button !== 0)
    return
  canvas.value!.setPointerCapture(e.pointerId)
  grabbed = cursor(e)
}
function pan(e: PointerEvent) {
  if (!grabbed)
    return
  const { width, fx, fz } = cursor(e)
  view.value = viewAt(width, grabbed.x, grabbed.z, fx, fz)
}

let observer: ResizeObserver | null = null
onMounted(() => {
  worker = new Worker(new URL('../../utils/mfoil/flowField.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data: field }: MessageEvent<Layer['field']>) => {
    const { flow, grid } = job!
    job = null
    if (grid === HOME)
      shown.value = { flow, layers: [{ grid, field }] }
    else if (grid === view.value && flow === toRaw(props.flow)) // else stale
      shown.value = { flow, layers: [shown.value!.layers[0], { grid, field }] }
    compute()
  }
  worker.onerror = () => (failed.value = true)
  compute()
  observer = new ResizeObserver(draw)
  observer.observe(canvas.value!)
})
onBeforeUnmount(() => {
  worker?.terminate()
  observer?.disconnect()
})
</script>

<template>
  <div>
    <p v-if="failed" class="text-xs text-error-700" role="alert">
      The flow field could not be computed.
    </p>
    <canvas
      ref="canvas"
      role="img"
      class="block aspect-[2/1] w-full cursor-grab touch-pan-y rounded bg-gray-100 active:cursor-grabbing"
      :aria-label="scale && shown ? `${mode === 'velocity' ? 'Velocity' : 'Pressure'} field around ${name} at ${shown.flow.alpha}° angle of attack: ${quantity} colored from ${scale.min.toFixed(2)} to ${scale.max.toFixed(2)}` : `Flow field around ${name}, computing`"
      @wheel.prevent="zoom"
      @pointerdown="grab"
      @pointermove="pan"
      @pointerup="grabbed = null"
      @pointercancel="grabbed = null"
      @dblclick="view = HOME"
    />
    <div v-if="scale" class="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-gray-700">
      <div class="flex items-center gap-2">
        {{ quantity }}
        <span class="num text-gray-900">{{ scale.min.toFixed(2) }}</span>
        <span class="h-2.5 w-40 rounded-sm" :style="gradient" aria-hidden="true" />
        <span class="num text-gray-900">{{ scale.max.toFixed(2) }}</span>
      </div>
      <span>Palest = {{ scale.mid === freestream ? `freestream (${freestream})` : scale.mid.toFixed(2) }}</span>
      <span v-if="boundaryLayer" class="flex items-center gap-1.5">
        <span class="w-5 border-t-2 border-dashed border-green-500" aria-hidden="true" />
        Displacement thickness δ*
      </span>
      <VButton type="button" color="light" size="sm" class="ml-auto" :disabled="view === HOME" @click="view = HOME">
        <Icon name="heroicons:arrow-path" class="h-4 w-4" aria-hidden="true" />
        Reset zoom
      </VButton>
    </div>
  </div>
</template>
