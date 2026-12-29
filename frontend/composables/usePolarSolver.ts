/**
 * Solver choice of the Airfoil Designer and Airfoil Generator: NeuralFoil on the server or NFoil in the browser, both giving one polar.
 */
import { ref, watch } from 'vue'
import { type Conditions, type Polar, angleCount } from '../utils/airfoilDesigner.ts'
import type { NACACoordinates } from './useNACAGenerator.ts'
import { useMfoil } from './useMfoil.ts'

export type Solver = 'neural' | 'mfoil'

const MFOIL_MAX_ANGLES = 100 // same limit as the Numerical Analysis 2D page
const NEURAL_MAX_ANGLES = 200 // TRANSIENT_MAX_ANGLES in backend/main.py
export const SOLVERS: { key: Solver; label: string }[] = [{ key: 'neural', label: 'NeuralFoil' }, { key: 'mfoil', label: 'NFoil' }]

/** Why a solver would refuse these conditions, or '' when it can run them */
export function solverRefusal(s: Solver, c: Conditions) {
  const n = angleCount(c)
  if (s === 'mfoil' && c.mach >= 0.7)
    return 'NFoil needs a Mach number below 0.7.'
  const max = s === 'mfoil' ? MFOIL_MAX_ANGLES : NEURAL_MAX_ANGLES
  if (n > max)
    return `That is ${n} angles; ${s === 'mfoil' ? 'NFoil' : 'NeuralFoil'} is limited to ${max}.`
  return ''
}

/** Solver and flow conditions of a run, shown above its polars */
export function solverCaption(s: Solver, c: Conditions) {
  return [
    SOLVERS.find(o => o.key === s)!.label,
    `Re ${(c.reynolds * 1000).toLocaleString('en-US')}`,
    `Mach ${c.mach}`,
  ].join(' · ')
}

export function usePolarSolver() {
  const config = useRuntimeConfig()
  const solver = ref<Solver>('neural')
  const mfoil = useMfoil()

  async function runNeural(g: NACACoordinates, name: string, c: Conditions): Promise<Polar> {
    const res = await $fetch<Polar>(`${config.public.backendUrl}/api/analyze-transient`, {
      method: 'POST',
      body: {
        upper_x: g.upperX,
        upper_y: g.upperY,
        lower_x: g.lowerX,
        lower_y: g.lowerY,
        reynolds: c.reynolds * 1000,
        mach: c.mach,
        alpha_start: c.alphaStart,
        alpha_end: c.alphaEnd,
        alpha_step: c.alphaStep,
        n_crit: c.nCrit,
        airfoil_name: name,
      },
    })
    if (![res?.alpha, res?.CL, res?.CD, res?.CM].every(Array.isArray))
      throw new Error('The analysis returned no polar.')
    return { alpha: res.alpha, CL: res.CL, CD: res.CD, CM: res.CM }
  }

  function runMfoil(g: NACACoordinates, c: Conditions): Promise<Polar> {
    return new Promise((resolve, reject) => {
      mfoil.run({
        upperX: [...g.upperX].reverse(), // mfoil takes the upper surface TE -> LE
        upperY: [...g.upperY].reverse(),
        lowerX: g.lowerX,
        lowerY: g.lowerY,
        reynolds: c.reynolds * 1000,
        mach: c.mach,
        ncrit: c.nCrit,
        alphas: Array.from({ length: angleCount(c) }, (_, i) => Math.round((c.alphaStart + i * c.alphaStep) * 1e6) / 1e6),
        npanel: 160,
      })
      const stop = watch(mfoil.status, (status) => {
        if (status === 'running')
          return
        stop()
        if (status !== 'done')
          return reject(new Error(mfoil.error.value || 'Stopped'))
        const pts = mfoil.points.value.filter(pt => pt.converged)
        if (!pts.length)
          return reject(new Error('NFoil did not converge at any angle for this shape.'))
        resolve({ alpha: pts.map(pt => pt.alpha), CL: pts.map(pt => pt.cl), CD: pts.map(pt => pt.cd), CM: pts.map(pt => pt.cm) })
      })
    })
  }

  /** Polar of one shape with the chosen solver; coordinates(n) gives both surfaces LE -> TE */
  const runPolar = (coordinates: (n: number) => NACACoordinates, name: string, c: Conditions) =>
    solver.value === 'neural' ? runNeural(coordinates(150), name, c) : runMfoil(coordinates(100), c)

  return { solver, mfoil, runPolar }
}
