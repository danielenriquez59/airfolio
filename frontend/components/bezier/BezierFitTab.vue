<script setup lang="ts">
import type { BezierFitResponse, ReparametrizedPoints } from '~/composables/useBezierFit'
import { reparametrizeBezierPoints, regenerateFittedCurve } from '~/composables/useBezierFit'
import { triggerDownload, sanitizeFilename, buildSeligString, buildLednicerString } from '~/composables/useAirfoilDownload'

interface Props {
  upperX: number[]
  upperY: number[]
  lowerX: number[]
  lowerY: number[]
  airfoilName: string
}

const props = defineProps<Props>()

const { submitBezierFit } = useBezierFit()

// State
const bezierOrder = ref(6)
const isLoading = ref(false)
const error = ref<string | null>(null)
const fitResult = defineModel<BezierFitResponse | null>('fit', { default: null })
const reparamCount = ref(80)
const reparamPoints = ref<ReparametrizedPoints | null>(null)
const exportFormat = ref<'selig' | 'lednicer' | 'csv'>('selig')
const controlPointsEdited = ref(false)
const showCurvature = ref(false)

const geometryKey = computed(
  () => `${props.airfoilName}:${props.upperX.length}:${props.lowerX.length}:${props.upperX[0]}:${props.lowerX[0]}`,
)

watch(geometryKey, () => {
  fitResult.value = null
  reparamPoints.value = null
  error.value = null
  controlPointsEdited.value = false
})

// Run Bezier fit
const runBezierFit = async () => {
  isLoading.value = true
  error.value = null
  reparamPoints.value = null
  controlPointsEdited.value = false

  try {
    fitResult.value = await submitBezierFit({
      upper_x: props.upperX,
      upper_y: props.upperY,
      lower_x: props.lowerX,
      lower_y: props.lowerY,
      order: bezierOrder.value,
    })
  } catch (err: any) {
    error.value = err.data?.detail || err.message || 'Bezier fitting failed'
    console.error('Bezier fit error:', err)
  } finally {
    isLoading.value = false
  }
}

/** Update one control-point Y and refresh that surface's fitted curve. */
const updateControlPointY = (surface: 'upper' | 'lower', index: number, raw: string) => {
  if (!fitResult.value)
    return

  const y = Number.parseFloat(raw)
  if (!Number.isFinite(y))
    return

  const key = surface === 'upper' ? 'upper_control_points' : 'lower_control_points'
  const curveKey = surface === 'upper' ? 'upper_curve' : 'lower_curve'
  const cps = fitResult.value[key]
  if (index < 0 || index >= cps.y.length)
    return

  const nextY = [...cps.y]
  nextY[index] = y
  const nextCps = { x: cps.x, y: nextY }

  fitResult.value = {
    ...fitResult.value,
    [key]: nextCps,
    [curveKey]: regenerateFittedCurve(nextCps),
  }
  controlPointsEdited.value = true
  reparamPoints.value = null
}

// Export control points
const exportControlPoints = () => {
  if (!fitResult.value) return

  const lines: string[] = []
  lines.push(`# Bezier Control Points for ${props.airfoilName}`)
  lines.push(`# Order: ${fitResult.value.order}`)
  lines.push(`# Upper max error: ${fitResult.value.upper_max_error_pct.toFixed(4)}% chord`)
  lines.push(`# Lower max error: ${fitResult.value.lower_max_error_pct.toFixed(4)}% chord`)
  if (controlPointsEdited.value)
    lines.push('# Note: control points were edited after the last fit')
  lines.push('')
  lines.push('# Upper Surface Control Points')
  lines.push('# X, Y')
  fitResult.value.upper_control_points.x.forEach((x, i) => {
    lines.push(`${x.toFixed(8)}, ${fitResult.value!.upper_control_points.y[i].toFixed(8)}`)
  })
  lines.push('')
  lines.push('# Lower Surface Control Points')
  lines.push('# X, Y')
  fitResult.value.lower_control_points.x.forEach((x, i) => {
    lines.push(`${x.toFixed(8)}, ${fitResult.value!.lower_control_points.y[i].toFixed(8)}`)
  })

  triggerDownload(lines.join('\n'), `${sanitizeFilename(props.airfoilName)}_bezier_cp.txt`)
}

// Reparametrize points
const runReparametrize = () => {
  if (!fitResult.value) return
  reparamPoints.value = reparametrizeBezierPoints(fitResult.value, reparamCount.value)
}

// Export reparametrized points in selected format
const exportReparamPoints = () => {
  if (!reparamPoints.value) return

  const baseName = sanitizeFilename(props.airfoilName)
  const { upper, lower } = reparamPoints.value

  if (exportFormat.value === 'selig') {
    const content = buildSeligString(props.airfoilName, upper.x, upper.y, lower.x, lower.y)
    triggerDownload(content, `${baseName}_reparam_selig.dat`)
  }
  else if (exportFormat.value === 'lednicer') {
    const content = buildLednicerString(props.airfoilName, upper.x, upper.y, lower.x, lower.y)
    triggerDownload(content, `${baseName}_reparam_lednicer.dat`)
  }
  else if (exportFormat.value === 'csv') {
    const lines: string[] = ['x,y']
    for (let i = 0; i < upper.x.length; i++)
      lines.push(`${upper.x[i].toFixed(8)},${upper.y[i].toFixed(8)}`)
    for (let i = 0; i < lower.x.length; i++)
      lines.push(`${lower.x[i].toFixed(8)},${lower.y[i].toFixed(8)}`)
    triggerDownload(lines.join('\n'), `${baseName}_reparam.csv`)
  }
}

// Available order options
const orderOptions = [3, 4, 5, 6, 7, 8, 9, 10]
const surfaces = ['upper', 'lower'] as const
</script>

<template>
  <div class="space-y-6">
    <!-- Controls -->
    <div class="flex flex-wrap items-end gap-3">
      <div>
        <label for="bezier-order" class="data-label mb-1 block">Order</label>
        <select
          id="bezier-order"
          v-model="bezierOrder"
          class="num block h-9 w-20 rounded-lg border-gray-300 text-sm focus:border-primary-500 focus:ring-primary-500"
          :disabled="isLoading"
        >
          <option v-for="n in orderOptions" :key="n" :value="n">
            {{ n }}
          </option>
        </select>
      </div>

      <VButton
        type="button"
        color="primary"
        :disabled="isLoading"
        @click="runBezierFit"
      >
        <Icon v-if="isLoading" name="heroicons:arrow-path-20-solid" class="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
        <Icon v-else name="heroicons:play" class="h-4 w-4 shrink-0" aria-hidden="true" />
        Run Bezier Fit
      </VButton>

      <div class="flex items-end gap-2">
        <div>
          <label for="bezier-reparam-count" class="data-label mb-1 block">Points</label>
          <input
            id="bezier-reparam-count"
            v-model.number="reparamCount"
            type="number"
            min="5"
            max="500"
            :disabled="!fitResult || isLoading"
            class="num block h-9 w-20 rounded-lg border-gray-300 text-sm focus:border-primary-500 focus:ring-primary-500 disabled:cursor-not-allowed disabled:bg-gray-100"
          >
        </div>
        <VButton
          type="button"
          color="light"
          :disabled="!fitResult || isLoading"
          @click="runReparametrize"
        >
          <Icon name="heroicons:arrow-path" class="h-4 w-4" aria-hidden="true" />
          Reparametrize
        </VButton>
      </div>

      <label class="flex h-9 cursor-pointer items-center gap-2 text-sm font-medium text-gray-700">
        <input
          v-model="showCurvature"
          type="checkbox"
          class="rounded border-gray-300 text-primary-600 focus:ring-primary-500"
        >
        Show curvature
      </label>
    </div>

    <VStateBlock v-if="error" variant="error" title="Bezier fit failed" :description="error" />

    <!-- Geometry plot (always visible) -->
    <section aria-labelledby="bezier-geometry-title">
      <h3 id="bezier-geometry-title" class="mb-2 text-sm font-semibold text-gray-900">
        Geometry
      </h3>
      <div class="relative">
        <div
          v-if="isLoading"
          class="absolute inset-0 z-10 flex items-center justify-center bg-white/70"
        >
          <VStateBlock variant="loading" title="Fitting Bezier curves" />
        </div>
        <BezierFitPlot
          :original-upper-x="upperX"
          :original-upper-y="upperY"
          :original-lower-x="lowerX"
          :original-lower-y="lowerY"
          :fitted-upper-x="fitResult?.upper_curve.x"
          :fitted-upper-y="fitResult?.upper_curve.y"
          :fitted-lower-x="fitResult?.lower_curve.x"
          :fitted-lower-y="fitResult?.lower_curve.y"
          :upper-control-points="fitResult?.upper_control_points"
          :lower-control-points="fitResult?.lower_control_points"
          :reparam-upper-x="reparamPoints?.upper.x"
          :reparam-upper-y="reparamPoints?.upper.y"
          :reparam-lower-x="reparamPoints?.lower.x"
          :reparam-lower-y="reparamPoints?.lower.y"
        />
      </div>
      <p v-if="!fitResult && !isLoading" class="mt-2 text-sm text-gray-500">
        Select a Bezier order and click "Run Bezier Fit" to overlay fitted curves on the loaded points.
      </p>
    </section>

    <!-- Curvature plot -->
    <section v-if="showCurvature" aria-labelledby="bezier-curvature-title" class="border-t border-gray-200 pt-5">
      <h3 id="bezier-curvature-title" class="mb-2 text-sm font-semibold text-gray-900">
        Curvature
      </h3>
      <BezierCurvaturePlot
        :upper-x="upperX"
        :upper-y="upperY"
        :lower-x="lowerX"
        :lower-y="lowerY"
        :upper-control-points="fitResult?.upper_control_points"
        :lower-control-points="fitResult?.lower_control_points"
      />
    </section>

    <!-- Fit results -->
    <section v-if="fitResult" aria-labelledby="bezier-results-title" class="space-y-4 border-t border-gray-200 pt-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h3 id="bezier-results-title" class="text-sm font-semibold text-gray-900">
          Fit results
        </h3>
        <div class="flex flex-wrap items-center gap-2">
          <VButton type="button" color="light" size="sm" @click="exportControlPoints">
            <Icon name="heroicons:arrow-down-tray" class="h-4 w-4" aria-hidden="true" />
            Control points
          </VButton>
          <template v-if="reparamPoints">
            <label for="bezier-export-format" class="sr-only">Reparametrized points format</label>
            <select
              id="bezier-export-format"
              v-model="exportFormat"
              class="block h-8 rounded-lg border-gray-300 py-0 text-sm focus:border-primary-500 focus:ring-primary-500"
            >
              <option value="selig">Selig (.dat)</option>
              <option value="lednicer">Lednicer (.dat)</option>
              <option value="csv">CSV (.csv)</option>
            </select>
            <VButton type="button" color="light" size="sm" @click="exportReparamPoints">
              <Icon name="heroicons:arrow-down-tray" class="h-4 w-4" aria-hidden="true" />
              Reparametrized points
            </VButton>
          </template>
        </div>
      </div>

      <dl class="grid grid-cols-2 gap-4">
        <VStat label="Upper max error" :value="fitResult.upper_max_error_pct.toFixed(4)" unit="% chord" />
        <VStat label="Lower max error" :value="fitResult.lower_max_error_pct.toFixed(4)" unit="% chord" />
      </dl>
      <p v-if="controlPointsEdited" class="text-xs text-warning-700">
        Control points edited — curve updated live. Max error values are from the last fit. Reparametrize to refresh exported points.
      </p>

      <!-- Control Points Tables -->
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div v-for="surface in surfaces" :key="surface" class="min-w-0">
          <h4 class="text-sm font-medium text-gray-700">
            {{ surface === 'upper' ? 'Upper' : 'Lower' }} surface control points
          </h4>
          <p class="mb-2 text-xs text-gray-500">
            X is fixed by the fit. Edit Y to reshape the curve.
          </p>
          <div class="max-h-60 overflow-auto rounded-lg border border-gray-200">
            <table class="min-w-full text-xs">
              <thead class="sticky top-0 bg-gray-50">
                <tr>
                  <th scope="col" class="data-label px-3 py-2 text-left">
                    Index
                  </th>
                  <th scope="col" class="data-label px-3 py-2 text-right">
                    X
                  </th>
                  <th scope="col" class="data-label px-3 py-2 text-right">
                    Y
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-100 bg-white">
                <tr v-for="(x, i) in (surface === 'upper' ? fitResult.upper_control_points : fitResult.lower_control_points).x" :key="i">
                  <td class="num px-3 py-1.5 text-gray-500">
                    P{{ i }}
                  </td>
                  <td class="num px-3 py-1.5 text-right text-gray-900">
                    {{ x.toFixed(6) }}
                  </td>
                  <td class="px-3 py-1">
                    <input
                      type="number"
                      step="any"
                      :aria-label="`${surface} control point P${i} y`"
                      :value="(surface === 'upper' ? fitResult.upper_control_points : fitResult.lower_control_points).y[i]"
                      class="num h-8 w-full min-w-[6rem] rounded-md border border-gray-300 px-2 text-right text-xs text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                      @change="updateControlPointY(surface, i, ($event.target as HTMLInputElement).value)"
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <p class="text-xs italic text-gray-500">
      *Now using faster linear least squares algorithm — Thanks Hunter
    </p>
  </div>
</template>
