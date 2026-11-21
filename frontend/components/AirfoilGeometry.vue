<script setup lang="ts">
import { Scatter } from 'vue-chartjs'
import { Chart as ChartJS } from 'chart.js'

// Plugin to draw a horizontal line at y=0
const zeroLinePlugin = {
  id: 'zeroLine',
  afterDatasetsDraw(chart: any) {
    const yScale = chart.scales.y
    if (!yScale) return

    const zeroPixel = yScale.getPixelForValue(0)
    const ctx = chart.ctx
    const xMin = chart.chartArea.left
    const xMax = chart.chartArea.right

    ctx.save()
    ctx.strokeStyle = chartColors.border
    ctx.lineWidth = 1
    ctx.setLineDash([5, 5])
    ctx.beginPath()
    ctx.moveTo(xMin, zeroPixel)
    ctx.lineTo(xMax, zeroPixel)
    ctx.stroke()
    ctx.restore()
  },
}

registerCharts()
ChartJS.register(zeroLinePlugin)

interface GeometryData {
  name: string
  upperX: number[]
  upperY: number[]
  lowerX: number[]
  lowerY: number[]
  color?: string
  dashed?: boolean
}

interface Props {
  /** Upper surface X coordinates (for single geometry, backward compatibility) */
  upperX?: number[]
  /** Upper surface Y coordinates (for single geometry, backward compatibility) */
  upperY?: number[]
  /** Lower surface X coordinates (for single geometry, backward compatibility) */
  lowerX?: number[]
  /** Lower surface Y coordinates (for single geometry, backward compatibility) */
  lowerY?: number[]
  /** Multiple geometries for overlay (takes precedence over single geometry props) */
  geometries?: GeometryData[]
  /** Airfoil name for title */
  name?: string
  /** Show grid */
  showGrid?: boolean
  /** Show legend */
  showLegend?: boolean
  /** Chart height */
  height?: number
  /** Aspect ratio (width/height). Use null for 1:1 scaling based on data range */
  aspectRatio?: number | null
  /** Enable zoom and pan */
  zoomable?: boolean
  /** Show data points on hover */
  showPointsOnHover?: boolean
  /** Show the marker toggle control */
  showMarkerToggle?: boolean
  /** Show title */
  showTitle?: boolean
  /** Show X/Y tick labels with equal step size on both axes */
  showTicks?: boolean
  /** Tick step for both axes when showTicks is true (e.g. 0.1 over 0–1) */
  tickStep?: number
  /** With a numeric aspectRatio and no ticks, widen the y range so one x unit equals one y unit on screen */
  equalScale?: boolean
  /** Render only the SVG outline (no Chart.js, zoom or tooltips) */
  static?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  showGrid: true,
  showLegend: false,
  aspectRatio: 2.5,
  zoomable: false,
  showPointsOnHover: false,
  showMarkerToggle: false,
  showTitle: false,
  showTicks: false,
  tickStep: 0.1,
  equalScale: false,
  static: false,
})

// Chart instance reference for zoom reset
const chartRef = ref<InstanceType<typeof Scatter> | null>(null)

// Marker visibility state (hidden by default)
const showMarkers = ref(false)

// Process coordinate data
const chartData = computed(() => {
  const datasets: any[] = []

  // Use geometries prop if provided, otherwise fall back to single geometry props
  if (props.geometries && props.geometries.length > 0) {
    // Multiple geometries mode
    props.geometries.forEach((geom, index) => {
      let upperCoords: Array<[number, number]> = []
      let lowerCoords: Array<[number, number]> = []

      if (geom.upperX && geom.upperY) {
        upperCoords = geom.upperX
          .map((x, i) => [x, geom.upperY[i]] as [number, number])
          .sort((a, b) => b[0] - a[0]) // Descending X order
      }
      if (geom.lowerX && geom.lowerY) {
        lowerCoords = geom.lowerX
          .map((x, i) => [x, geom.lowerY[i]] as [number, number])
          .sort((a, b) => a[0] - b[0]) // Ascending X order
      }

      const allCoords = [...upperCoords, ...lowerCoords]
      const color = geom.color || seriesColor(index)

      datasets.push({
        label: geom.name,
        data: allCoords.map(([x, y]) => ({ x, y })),
        borderColor: color,
        backgroundColor: `${color}20`, // 20% opacity
        showLine: true,
        pointRadius: showMarkers.value ? 2 : 0,
        pointHoverRadius: showMarkers.value ? 4 : 0,
        pointHoverBorderWidth: 2,
        pointHoverBorderColor: color,
        pointHoverBackgroundColor: 'rgb(255, 255, 255)',
        borderWidth: 2,
        borderDash: geom.dashed ? [5, 4] : undefined,
        tension: 0.1,
        fill: false, // Don't fill when overlaying multiple geometries
      })
    })
  } else {
    // Single geometry mode (backward compatibility)
    let upperCoords: Array<[number, number]> = []
    let lowerCoords: Array<[number, number]> = []

    if (props.upperX && props.upperY) {
      upperCoords = props.upperX
        .map((x, i) => [x, props.upperY![i]] as [number, number])
        .sort((a, b) => b[0] - a[0]) // Descending X order
    }
    if (props.lowerX && props.lowerY) {
      lowerCoords = props.lowerX
        .map((x, i) => [x, props.lowerY![i]] as [number, number])
        .sort((a, b) => a[0] - b[0]) // Ascending X order
    }

    const allCoords = [...upperCoords, ...lowerCoords]

    datasets.push({
      label: props.name || 'Airfoil Profile',
      data: allCoords.map(([x, y]) => ({ x, y })),
      borderColor: chartColors.primary,
      backgroundColor: `${chartColors.primary}1a`, // 10% opacity
      showLine: true,
      pointRadius: showMarkers.value ? 2 : 0,
      pointHoverRadius: showMarkers.value ? 4 : 0,
      pointHoverBorderWidth: 2,
      pointHoverBorderColor: chartColors.primary,
      pointHoverBackgroundColor: 'rgb(255, 255, 255)',
      borderWidth: 2,
      tension: 0.1,
      // 'origin' clips the fill to the x-span between the first and last points, both at the trailing edge, so nothing draws
      fill: 'shape',
    })
  }

  return { datasets }
})

// Calculate axis ranges dynamically
const axisRanges = computed(() => {
  const allX: number[] = []
  const allY: number[] = []

  if (props.geometries && props.geometries.length > 0) {
    // Multiple geometries mode - collect from all geometries
    props.geometries.forEach(geom => {
      if (geom.upperX) allX.push(...geom.upperX)
      if (geom.lowerX) allX.push(...geom.lowerX)
      if (geom.upperY) allY.push(...geom.upperY)
      if (geom.lowerY) allY.push(...geom.lowerY)
    })
  } else {
    // Single geometry mode (backward compatibility)
    if (props.upperX) allX.push(...props.upperX)
    if (props.lowerX) allX.push(...props.lowerX)
    if (props.upperY) allY.push(...props.upperY)
    if (props.lowerY) allY.push(...props.lowerY)
  }

  // Use min/max values directly
  const xMin = Math.min(...allX)
  const xMax = Math.max(...allX)
  const yMin = Math.min(...allY)
  const yMax = Math.max(...allY)

  return {
    xMin,
    xMax,
    yMin,
    yMax,
  }
})

// Calculate 1:1 aspect ratio based on data range
const calculatedAspectRatio = computed(() => {
  if (props.aspectRatio === null) {
    // Calculate aspect ratio to maintain 1:1 scale (equal units on both axes)
    const ranges = axisRanges.value
    const xRange = ranges.xMax - ranges.xMin
    const yRange = ranges.yMax - ranges.yMin
    
    if (xRange === 0 || yRange === 0) return 1
    
    // Maintain aspect ratio so 1 unit in X equals 1 unit in Y visually
    return xRange / yRange
  }
  return props.aspectRatio
})

// Axis limits drawn by the chart; the SVG outline uses the same box
const axisLimits = computed(() => {
  const ranges = axisRanges.value
  const equal = props.equalScale && typeof props.aspectRatio === 'number' && !props.showTicks
  const ySpan = equal ? Math.max(ranges.yMax - ranges.yMin, (ranges.xMax - ranges.xMin) / (props.aspectRatio as number)) : 0
  const yMid = (ranges.yMin + ranges.yMax) / 2
  return {
    equal,
    ySpan,
    yMid,
    xMin: props.showTicks ? 0 : ranges.xMin,
    xMax: props.showTicks ? 1 : ranges.xMax,
    yMin: equal ? yMid - ySpan / 2 : props.showTicks
      ? Math.floor(ranges.yMin / props.tickStep) * props.tickStep
      : (props.aspectRatio === null ? ranges.yMin : ranges.yMin - 0.001),
    yMax: equal ? yMid + ySpan / 2 : props.showTicks
      ? Math.ceil(ranges.yMax / props.tickStep) * props.tickStep
      : (props.aspectRatio === null ? ranges.yMax : ranges.yMax + 0.001),
  }
})

// Server-rendered outline: same datasets, colours and box as the chart, so it shows before JS loads
const outline = computed(() => {
  const { xMin, xMax, yMin, yMax } = axisLimits.value
  const dx = xMax - xMin
  const dy = yMax - yMin
  if (!(dx > 0 && dy > 0 && Number.isFinite(dx) && Number.isFinite(dy)))
    return null
  const paths = chartData.value.datasets
    .map((ds: any) => ({
      d: outlinePath(ds.data, ds.fill),
      stroke: ds.borderColor,
      fill: ds.fill ? ds.backgroundColor : 'none',
      dash: ds.borderDash?.join(' '),
    }))
    .filter((p: { d: string }) => p.d)
  if (!paths.length)
    return null
  return {
    viewBox: `${xMin} ${-yMax} ${dx} ${dy}`,
    paths,
    zeroLine: (yMin < 0 && yMax > 0) ? `M${xMin} 0H${xMax}` : null,
  }
})

// Used both as the ClientOnly fallback and as the whole plot in static mode
function Outline() {
  const o = outline.value
  if (!o)
    return null
  const line = { 'vector-effect': 'non-scaling-stroke' }
  // Pixel padding, not a viewBox margin: x and y scale differently, and the stroke must not be clipped
  return h('div', {
    class: 'w-full p-1',
    style: props.height ? { height: '100%' } : { aspectRatio: String(calculatedAspectRatio.value) },
  }, h('svg', {
    'viewBox': o.viewBox,
    'preserveAspectRatio': 'none',
    'aria-hidden': 'true',
    'class': 'block h-full w-full overflow-visible',
  }, [
    o.zeroLine && h('path', { ...line, 'd': o.zeroLine, 'stroke': chartColors.border, 'stroke-width': 1, 'stroke-dasharray': '5 5' }),
    ...o.paths.map(p => h('path', { ...line, 'd': p.d, 'stroke': p.stroke, 'stroke-width': 2, 'stroke-dasharray': p.dash, 'fill': p.fill, 'stroke-linejoin': 'round' })),
  ]))
}

const chartOptions = computed(() => {
  const ranges = axisRanges.value
  const { equal, ySpan, yMid } = axisLimits.value

  return {
    responsive: true,
    maintainAspectRatio: props.height ? false : true,
    aspectRatio: calculatedAspectRatio.value,
    plugins: {
      title: {
        display: props.showTitle && !!props.name,
        text: props.name ? `Airfoil Profile` : '',
        color: chartColors.title,
        font: { ...chartFonts.sans, size: 14, weight: 600 },
        padding: {
          top: 10,
          bottom: 20,
        },
      },
      legend: {
        display: props.showLegend,
        position: 'top' as const,
        ...themedLegend,
      },
      tooltip: {
        ...themedTooltip,
        enabled: true,
        intersect: false,
        mode: (showMarkers.value ? 'nearest' : 'index') as 'nearest' | 'index',
        callbacks: {
          label: (context: any) => {
            const point = context.raw
            return `x: ${point.x.toFixed(6)}, y: ${point.y.toFixed(6)}`
          },
        },
      },
      ...(props.zoomable && {
        zoom: {
          zoom: {
            wheel: {
              enabled: true,
            },
            pinch: {
              enabled: true,
            },
            mode: 'xy' as const,
          },
          pan: {
            enabled: true,
            mode: 'xy' as const,
          },
          limits: {
            x: {
              min: props.showTicks ? 0 : ranges.xMin,
              max: props.showTicks ? 1 : ranges.xMax,
            },
            y: equal ? { min: yMid - ySpan / 2, max: yMid + ySpan / 2 } : {
              min: props.showTicks
                ? Math.floor(ranges.yMin / props.tickStep) * props.tickStep
                : ranges.yMin,
              max: props.showTicks
                ? Math.ceil(ranges.yMax / props.tickStep) * props.tickStep
                : ranges.yMax,
            },
          },
        },
      }),
    },
    scales: {
      x: {
        type: 'linear' as const,
        position: 'bottom' as const,
        min: axisLimits.value.xMin,
        max: axisLimits.value.xMax,
        ...themedAxis(),
        grid: {
          display: props.showGrid,
          color: chartColors.grid,
          ...(equal && { drawTicks: false }), // the 8 px tick gutter would skew the plot area off the canvas ratio
        },
        ticks: {
          ...themedAxis().ticks,
          display: props.showTicks,
          stepSize: props.showTicks ? props.tickStep : 10,
          callback: function(value: any) {
            const num = typeof value === 'number' ? value : parseFloat(value)
            // Format to at most 2 decimal places, removing trailing zeros
            return parseFloat(num.toFixed(2)).toString()
          },
        },
      },
      y: {
        type: 'linear' as const,
        min: axisLimits.value.yMin,
        max: axisLimits.value.yMax,
        ...themedAxis(),
        grid: {
          display: props.showGrid,
          color: chartColors.grid,
          ...(equal && { drawTicks: false }), // the 8 px tick gutter would skew the plot area off the canvas ratio
        },
        ticks: {
          ...themedAxis().ticks,
          display: props.showTicks,
          stepSize: props.showTicks ? props.tickStep : 5,
          callback: function(value: any) {
            const num = typeof value === 'number' ? value : parseFloat(value)
            // Format to at most 2 decimal places, removing trailing zeros
            return parseFloat(num.toFixed(2)).toString()
          },
        },
      },
    },
    elements: {
      line: {
        tension: 0.1,
      },
    },
  }
})

// Reset zoom function
const resetZoom = () => resetChartZoom([chartRef.value])

// Toggle marker visibility
const toggleMarkers = () => {
  showMarkers.value = !showMarkers.value
}

// Watch showPointsOnHover prop to sync initial state
watch(() => props.showPointsOnHover, (newVal) => {
  showMarkers.value = newVal
}, { immediate: true })
</script>

<template>
  <div class="w-full">
    <!-- Control Buttons - Above Chart -->
    <div v-if="!props.static && (zoomable || showMarkerToggle)" class="hidden sm:flex gap-2 justify-end mb-2">
      <VButton
        v-if="zoomable"
        type="button"
        color="light"
        size="sm"
        @click="resetZoom"
      >
        <Icon name="heroicons:arrows-pointing-out" class="h-4 w-4" aria-hidden="true" />
        <span>Reset Zoom</span>
      </VButton>
      <VButton
        v-if="showMarkerToggle"
        type="button"
        color="light"
        size="sm"
        :aria-pressed="showMarkers"
        @click="toggleMarkers"
      >
        <Icon :name="showMarkers ? 'heroicons:eye-slash' : 'heroicons:eye'" class="h-4 w-4" aria-hidden="true" />
        <span>{{ showMarkers ? 'Hide Markers' : 'Show Markers' }}</span>
      </VButton>
    </div>

    <!-- Chart Container -->
    <div class="relative overflow-hidden" :style="props.height ? { height: `${props.height}px`, maxHeight: `${props.height}px` } : {}">
      <ClientOnly v-if="!props.static">
        <Scatter
          ref="chartRef"
          :data="chartData"
          :options="chartOptions"
        />
        <template #fallback>
          <Outline />
        </template>
      </ClientOnly>
      <Outline v-else />
    </div>
  </div>
</template>
