// Public API of the nfoil port (references/nfoil/nfoil.py, MIT licence; full notice in geometry.ts): build
// with newMfoil(coords, npanel), set conditions, solve. Results are in M.post (cl, cd, cm, cdf, cdp,
// distributions) and M.vsol.Xt; M.glob.conv flags convergence.

import type { Mfoil } from './types.ts'
import type { SavedState } from './viscous.ts'
import { upgrade } from './types.ts'
import { TE_info, newMfoil } from './geometry.ts'
import { solve_inviscid } from './inviscid.ts'
import { restore_state, save_state, solve_viscous } from './viscous.ts'

export { newMfoil }
export type { Mfoil } from './types.ts'

export interface MfoilInput {
  upperX: number[] // TE -> LE, as stored in the database
  upperY: number[]
  lowerX: number[] // LE -> TE
  lowerY: number[]
  reynolds: number
  mach: number
  ncrit: number
  alphas: number[] // degrees
  npanel: number
  model?: 'standard' | 'thick' // 'thick': NFoil's param.upgrade() for thick sections; default 'standard'
}
/** One boundary-layer surface, ordered stagnation -> trailing edge */
export interface MfoilSurface {
  x: number[]
  cf: number[]
  ds: number[]
  th: number[]
  hk: number[]
  ue: number[]
}
/** Singularities of a converged point, for flowField.ts: airfoil nodes, then the wake */
export interface MfoilFlow {
  alpha: number // degrees
  x: number[] // airfoil nodes, lower TE -> LE -> upper TE
  z: number[]
  gamma: number[] // vortex strength at the airfoil nodes
  sigma: number[] // source strength of the airfoil panels, then of the wake panels
  wakeX: number[]
  wakeZ: number[]
  tcp: number // trailing-edge panel: |t x p| and t . p of TE_info
  tdp: number
  dispX: number[] // displacement-thickness line: airfoil nodes moved out by ds
  dispZ: number[]
}
export interface MfoilPoint {
  alpha: number
  converged: boolean
  reason?: string // why a point did not converge
  cl: number
  cd: number
  cm: number
  cdf: number
  cdp: number
  xtrUpper: number // transition x/c; the TE x when laminar to the trailing edge
  xtrLower: number
  x: number[] // airfoil surface nodes, lower TE -> LE -> upper TE (empty when the solve could not start)
  cp: number[]
  cpi: number[]
  upper: MfoilSurface
  lower: MfoilSurface
  flow?: MfoilFlow // converged points only
}

// Database surfaces (upper TE -> LE, lower LE -> TE, each including the LE) -> the coords loop for newMfoil:
// upper TE -> LE -> lower TE with the shared LE point once (a repeated point breaks the spline).
export function surfacesToCoords(ux: number[], uy: number[], lx: number[], ly: number[]): Float64Array {
  const k = (lx[0] === ux[ux.length - 1] && ly[0] === uy[uy.length - 1]) ? 1 : 0
  return Float64Array.from([...ux, ...lx.slice(k), ...uy, ...ly.slice(k)])
}

// nfoil.setoper for a prescribed alpha (degrees); giving Re makes the solve viscous; ncrit is M.param.ncrit
export function setoper(M: Mfoil, op: { alpha?: number; Re?: number; Ma?: number; ncrit?: number }): void {
  if (op.alpha !== undefined)
    M.oper.alpha = op.alpha
  if (op.Re !== undefined) {
    M.oper.Re = op.Re
    M.oper.viscous = true
  }
  if (op.Ma !== undefined)
    M.oper.Ma = op.Ma
  if (op.ncrit !== undefined)
    M.param.ncrit = op.ncrit
}

// nfoil.solve: solves the current point; returns the Newton residual history (empty when inviscid)
export function solve(M: Mfoil): number[] {
  if (!M.oper.viscous) {
    solve_inviscid(M)
    return []
  }
  solve_viscous(M)
  return M.glob.hist
}

function toFlow(M: Mfoil, alpha: number): MfoilFlow {
  const { foil: { N, x: X, s: S, t: T }, wake, vsol: { sgn }, post: P } = M
  const n = M.glob.Nsys
  const ue = M.glob.U.subarray(3 * n, 4 * n)
  // sigma_m of nfoil.py: source = d(ds ue)/ds on each panel
  const sources = (s: Float64Array, i0: number) => Array.from({ length: s.length - 1 }, (_, k) => {
    const j = i0 + k
    return (sgn[j + 1] * P.ds[j + 1] * ue[j + 1] - sgn[j] * P.ds[j] * ue[j]) / (s[k + 1] - s[k])
  })
  const [,,, tcp, tdp] = TE_info(X)
  const x = Array.from(X.subarray(0, N))
  const z = Array.from(X.subarray(N))
  return {
    alpha,
    x,
    z,
    gamma: x.map((_, i) => sgn[i] * ue[i]),
    sigma: [...sources(S, 0), ...sources(wake.s, N)],
    wakeX: Array.from(wake.x.subarray(0, wake.N)),
    wakeZ: Array.from(wake.x.subarray(wake.N)),
    tcp,
    tdp,
    dispX: x.map((v, i) => v - T[N + i] * P.ds[i]),
    dispZ: z.map((v, i) => v + T[i] * P.ds[i]),
  }
}

function toPoint(M: Mfoil, alpha: number): MfoilPoint {
  const { N, x: X } = M.foil
  const { post: P, vsol } = M
  const converged = M.glob.conv
  const surface = (si: number): MfoilSurface => {
    const pick = (a: Float64Array) => Array.from(vsol.Is[si] ?? [], j => a[j])
    return { x: pick(X), cf: pick(P.cf), ds: pick(P.ds), th: pick(P.th), hk: pick(P.Hk), ue: pick(P.ue) }
  }
  const nodes = (a: Float64Array) => Array.from(a.subarray(0, N))
  return {
    alpha,
    converged,
    ...(converged ? {} : { reason: 'Did not converge' }),
    cl: P.cl,
    cd: P.cd,
    cm: P.cm,
    cdf: P.cdf,
    cdp: P.cdp,
    xtrUpper: converged ? vsol.Xt[3] : NaN, // Xt is only set by a converged solve
    xtrLower: converged ? vsol.Xt[1] : NaN,
    x: P.cp.length ? nodes(X) : [],
    cp: nodes(P.cp),
    cpi: nodes(P.cpi),
    upper: surface(1),
    lower: surface(0),
    ...(converged ? { flow: toFlow(M, alpha) } : {}),
  }
}

// nfoil.solve_polar, calling onPoint as each angle finishes: starts from the angle nearest zero and works
// outwards (up, then down from that start point), each point from the previous converged one; solve_viscous
// has its own recovery when a point fails. Errors building the airfoil (bad geometry) throw.
export function solvePolar(input: MfoilInput, onPoint: (p: MfoilPoint) => void): void {
  const M = newMfoil(surfacesToCoords(input.upperX, input.upperY, input.lowerX, input.lowerY), input.npanel)
  // the spline paneling folds back on itself near the LE for some coordinate sets (Python too);
  // every solve would then fail, so fail the run instead
  const N = M.foil.N
  const X = M.foil.x
  for (let i = 1; i < N - 1; i++) {
    if ((X[i] - X[i - 1]) * (X[i + 1] - X[i]) + (X[N + i] - X[N + i - 1]) * (X[N + i + 1] - X[N + i]) < 0)
      throw new Error(`The ${input.npanel}-panel paneling of this airfoil folds back near x/c = ${X[i].toFixed(3)}; try Smooth airfoil or a different panel count.`)
  }
  setoper(M, { Re: input.reynolds, Ma: input.mach, ncrit: input.ncrit })
  if (input.model === 'thick')
    upgrade(M.param)
  const alphas = [...new Set(input.alphas)].sort((a, b) => a - b)
  const i0 = alphas.reduce((k, a, i) => (Math.abs(a) < Math.abs(alphas[k]) ? i : k), 0)
  let start: SavedState | null = null
  for (const branch of [alphas.slice(i0), alphas.slice(0, i0).reverse()]) {
    let good: SavedState | null = start
    if (good)
      restore_state(M, good)
    for (const alpha of branch) {
      setoper(M, { alpha })
      M.oper.initbl = !good
      solve(M)
      onPoint(toPoint(M, alpha))
      if (M.glob.conv) {
        good = save_state(M)
        start ??= good
      }
      else if (good) {
        restore_state(M, good)
      }
    }
  }
}
