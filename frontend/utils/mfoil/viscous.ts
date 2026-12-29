// Coupled viscous solver of nfoil.py: Newton iterations, stagnation point, continuation
// (references/nfoil/nfoil.py, MIT licence; full notice in geometry.ts). Prescribed angle of attack and
// free transition only.

import type { Mfoil } from './types.ts'
import type { BLSystem } from './march.ts'
import type { NewtonStep } from './eliminate.ts'
import { eliminate } from './eliminate.ts'
import { TE_info } from './geometry.ts'
import { build_gamma, build_wake, calc_force, get_ueinv, get_ueinv_alpha, init_thermo, param_vector, set_stag, set_wake_gap } from './inviscid.ts'
import { apply_step, assemble, march, newBLSystem, step_limit } from './march.ts'

// A failed attempt (Python's assertions inside solve_point); any other error is a bug and propagates
class SolverStop extends Error {}

function stopIf(cond: boolean, message: string): void {
  if (cond)
    throw new SolverStop(message)
}

// Working arrays of the coupled solver, with nodes in marching order (lower surface, upper surface, wake)
export class NewtonState {
  M: Mfoil
  P: Float64Array
  hTE: number
  N: number
  Nw: number
  n: number
  Istag = -1
  ord = new Int32Array(0)
  nl = 0
  nu = 0
  D = new Float64Array(0) // d(ue)/d(mass) [n x n]
  xi: Float64Array
  gap: Float64Array
  U: Float64Array // [n x 4]
  turb: Uint8Array
  xt = new Float64Array(2) // transition xi, -1 if laminar
  lim: Uint8Array
  sys: BLSystem
  Ru: Float64Array

  constructor(M: Mfoil) {
    this.M = M
    this.P = param_vector(M)
    this.hTE = TE_info(M.foil.x)[1]
    this.N = M.foil.N
    this.Nw = M.wake.N
    const n = this.n = this.N + this.Nw
    this.xi = new Float64Array(n)
    this.gap = new Float64Array(n)
    this.gap.set(M.vsol.wgap, this.N)
    this.U = new Float64Array(4 * n)
    this.turb = new Uint8Array(n)
    this.lim = new Uint8Array(n)
    this.sys = newBLSystem(n)
    this.Ru = new Float64Array(n)
    this.set_order()
  }

  // refreshes what depends on the stagnation point
  set_order(): void {
    const { M, n } = this
    if (this.Istag !== M.isol.Istag) {
      this.Istag = M.isol.Istag
      const ord = this.ord = Int32Array.from(M.vsol.Is.flatMap(I => [...I]))
      this.nl = this.Istag + 1
      this.nu = this.N - this.nl
      const { sgn, ue_mu } = M.vsol
      const D = this.D = new Float64Array(n * n)
      for (let i = 0; i < n; i++) {
        const r = ord[i] * n
        for (let j = 0; j < n; j++) D[i * n + j] = sgn[ord[i]] * ue_mu[r + ord[j]] * sgn[ord[j]]
      }
    }
    for (let i = 0; i < n; i++) this.xi[i] = M.isol.xi[this.ord[i]]
  }

  load(): void {
    const { M, n, ord } = this
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) this.U[4 * i + k] = M.glob.U[k * n + ord[i]]
      this.turb[i] = M.vsol.turb[ord[i]]
    }
    for (let k = 0; k < 2; k++) {
      const d = (M.vsol.str[k] - M.isol.sstag) * (k === 0 ? -1 : 1)
      this.xt[k] = Number.isNaN(d) ? -1 : d
    }
  }

  store(): void {
    const { M, n, ord } = this
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) M.glob.U[k * n + ord[i]] = this.U[4 * i + k]
      M.vsol.turb[ord[i]] = this.turb[i]
    }
    for (let k = 0; k < 2; k++)
      M.vsol.str[k] = this.xt[k] > 0 ? M.isol.sstag + (k === 0 ? -this.xt[k] : this.xt[k]) : NaN
  }

  march(mixed: boolean): number {
    return march(this.U, this.xi, this.gap, this.turb, this.nl, this.nu, this.Nw, this.hTE, this.P, mixed, this.xt, this.lim)
  }

  // residual norm of the whole system; pinned: the ue equation of the first station is dropped
  residual(uei: Float64Array, pinned = false): number {
    const { n, U, D, Ru, sys } = this
    assemble(U, this.xi, this.gap, this.turb, this.nl, this.nu, this.Nw, this.hTE, this.P, sys, this.xt, this.lim)
    let s = 0
    for (let i = 0; i < n; i++) {
      let r = U[4 * i + 3] - uei[this.ord[i]]
      for (let j = 0; j < n; j++) r -= D[i * n + j] * (U[4 * j + 1] * U[4 * j + 3])
      Ru[i] = (pinned && i === 0) ? 0 : r
      s += Ru[i] * Ru[i]
    }
    for (const r of sys.R) s += r * r
    for (let k = 0; k < 2; k++) {
      if (sys.jt[k] >= 0)
        s += sys.Rt[4 * k + 3] ** 2 // n(xt) = ncrit
    }
    return Math.sqrt(s)
  }

  solve(pinned = false): NewtonStep | null {
    const st = this.M.isol.sstag_ue
    const ua0 = get_ueinv_alpha(this.M)
    const ua = Float64Array.from(this.ord, i => ua0[i])
    let D = this.D
    if (pinned) {
      D = D.slice().fill(0, 0, this.n)
      ua[0] = 0
    }
    return eliminate(this.U, this.turb, this.xi, this.nl, this.nu, this.Nw, this.sys, D, this.Ru, st[0], st[1], ua)
  }

  // U += w dU, and the transition locations by w dx
  step(dU: Float64Array, dx0: number, dx1: number, w: number): void {
    apply_step(this.U, dU, w, this.turb, this.gap, this.N, this.P)
    const { xt } = this
    xt[0] = xt[0] > 0 ? Math.max(xt[0] + w * dx0, 1e-9) : -1
    xt[1] = xt[1] > 0 ? Math.max(xt[1] + w * dx1, 1e-9) : -1
    this.store()
  }
}

// Solves the viscous system at M.oper.alpha. With M.oper.initbl = false, starts from the current solution if
// there is one. If Newton fails, the point is approached from easier angles of attack.
export function solve_viscous(M: Mfoil): void {
  const oper = M.oper
  oper.viscous = true
  const warm = !oper.initbl && M.glob.conv && M.wake.N > 0
  const target = oper.alpha
  M.glob.hist = []
  let ok = solve_point(M, warm)
  if (!ok && warm)
    ok = solve_point(M, false)
  if (!ok)
    ok = continuation(M, target)
  M.glob.conv = ok
  if (M.glob.U.length > 0) // empty if no attempt found a stagnation point (Python crashes here)
    calc_force(M)
}

// One attempt at the current operating point; returns true if converged
function solve_point(M: Mfoil, warm: boolean): boolean {
  init_thermo(M)
  build_gamma(M)
  if (!(Math.abs(M.isol.alpha_wake - M.oper.alpha) <= 1e-9))
    build_wake(M)
  set_wake_gap(M)
  M.glob.conv = false
  M.glob.Nsys = M.foil.N + M.wake.N
  try {
    if (warm)
      predict(M)
    else
      init_boundary_layer(M)
    return solve_coupled(M)
  }
  catch (e) {
    if (e instanceof SolverStop)
      return false
    throw e
  }
}

// Approaches a difficult angle of attack through easier ones, with adaptive steps
function continuation(M: Mfoil, target: number): boolean {
  let a = NaN
  for (const f of [0.7, 0.4, 0.1, -0.2]) { // find a starting point that converges
    M.oper.alpha = f * target
    if (solve_point(M, false)) {
      a = M.oper.alpha
      break
    }
  }
  if (Number.isNaN(a)) {
    M.oper.alpha = target
    return false
  }
  let good = save_state(M)
  const da = target - a
  let h = Math.sign(da) * Math.min(Math.abs(da), 1)
  for (let k = 0; k < 60; k++) {
    M.oper.alpha = Math.abs(target - a) <= Math.abs(h) ? target : a + h
    if (solve_point(M, true)) {
      a = M.oper.alpha
      if (a === target)
        return true
      good = save_state(M)
      h *= 1.5
    }
    else {
      restore_state(M, good)
      h *= 0.35
      if (Math.abs(h) < 0.02)
        break
    }
  }
  M.oper.alpha = target // report the last attempt at the target
  return solve_point(M, true)
}

export interface SavedState {
  Istag: number
  uref: Float64Array
  str: Float64Array
  dxda: Float64Array
  turb: Uint8Array
  Xt: Float64Array
  U: Float64Array
  dUda: Float64Array | null
  alpha: number
}

export function save_state(M: Mfoil): SavedState {
  const { isol, vsol, glob } = M
  return structuredClone({ Istag: isol.Istag, uref: isol.uref, str: vsol.str, dxda: glob.dxda, turb: vsol.turb, Xt: vsol.Xt, U: glob.U, dUda: glob.dUda, alpha: glob.alpha })
}

export function restore_state(M: Mfoil, saved: SavedState): void {
  const { Istag, uref, str, dxda, turb, Xt, U, dUda, alpha } = structuredClone(saved)
  set_stag(M, Istag, uref[0], uref[1])
  Object.assign(M.vsol, { str, turb, Xt })
  Object.assign(M.glob, { dxda, U, dUda, alpha, conv: true })
}

// First-order prediction of the solution after a change in angle of attack
function predict(M: Mfoil): void {
  const { dUda, dxda } = M.glob
  const da = M.oper.alpha - M.glob.alpha
  if (!dUda || da === 0)
    return
  const S = new NewtonState(M)
  S.load()
  const dU = new Float64Array(4 * S.n)
  for (let i = 0; i < S.n; i++)
    for (let k = 0; k < 4; k++) dU[4 * i + k] = dUda[k * S.n + S.ord[i]] * da

  S.step(dU, da * dxda[0], da * dxda[1], step_limit(S.U, dU, S.turb, 1))
  move_stag(M)
}

// Moves the stagnation point to match the edge velocities in M.glob.U, whose ue changes sign on the nodes
// that have changed surface. pin: node next to which the stagnation point is held, -1 if none
function move_stag(M: Mfoil, pin = -1): void {
  const N = M.foil.N
  const n = M.glob.Nsys
  const ue = M.glob.U.subarray(3 * n)
  const q = M.isol.sgnue.map((s, i) => s * ue[i]) // clockwise velocity
  let j = M.isol.Istag
  if (ue[j + 1] < 0) { // move to larger s
    const k = q.findIndex((v, i) => i > j && v > 0)
    stopIf(k < 0, 'no stagnation point found')
    j = k - 1
  }
  else if (ue[j] < 0) { // move to smaller s
    const k = q.findLastIndex((v, i) => i <= j && v < 0)
    stopIf(k < 0, 'no stagnation point found')
    j = k
  }
  stopIf(!(j > 0 && j < N - 3), 'stagnation point at the trailing edge')
  for (let i = 0; i < N; i++) ue[i] = i <= j ? -q[i] : q[i]
  const umin = 1e-6 * M.oper.Vinf
  // no islands of negative ue away from the stagnation point
  for (let i = 0; i < n; i++) {
    if (ue[i] < umin)
      ue[i] = (i === j || i === j + 1) ? umin : Math.max(Math.abs(ue[i]), umin)
  }
  if (pin >= 0) {
    // stagnation point held just next to node pin (see solve_coupled)
    j = pin
    for (let i = 0; i < N; i++) ue[i] = Math.abs(q[i])
    const S = M.foil.s
    const e = 1e-3
    ue[j] = ue[j - 1] * e * (S[j + 1] - S[j]) / (S[j] - S[j - 1])
    set_stag(M, j, e, 1 - e)
    M.isol.sstag_ue.fill(0)
    return
  }
  // node adjacent to the stagnation point whose ue is at the lower limit, if any
  M.isol.onnode = ue[j] <= umin ? j : ue[j + 1] <= umin ? j + 1 : -1
  set_stag(M, j, ue[j], ue[j + 1])
}

// Initializes the BL on foil and wake by marching with the inviscid edge velocity
export function init_boundary_layer(M: Mfoil): void {
  const n = M.glob.Nsys
  // stagnation point of the inviscid solution
  const g = M.isol.gam
  const j = g.findIndex(v => v > 0)
  stopIf(!(j > 1 && j < M.foil.N - 2), 'no stagnation point')
  set_stag(M, j - 1, Math.max(-g[j - 1], 1e-6), Math.max(g[j], 1e-6))
  const ue = get_ueinv(M)
  const umin = 1e-6 * ue.reduce((a, u) => Math.max(a, Math.abs(u)), 0)
  M.glob.U = new Float64Array(4 * n)
  for (let i = 0; i < n; i++) M.glob.U[3 * n + i] = Math.max(ue[i], umin)
  M.vsol.turb = new Uint8Array(n)
  M.vsol.str = new Float64Array(2).fill(NaN)
  const S = new NewtonState(M)
  S.load()
  S.march(false)
  S.store()
  move_stag(M)
}

// Solves the coupled inviscid and viscous system from an initial BL state; returns true if converged.
// Each iteration
//   1. sweeps the BL equations at (nearly) fixed ue-Hk, so that they are satisfied station by station,
//      with the transition location found along the way
//   2. takes a Newton step on the coupled system: the BL equations are eliminated locally, and a dense
//      system remains for the edge velocity equation ue = uinv(alpha) + D (ue ds)
function solve_coupled(M: Mfoil): boolean {
  const { rtol, niglob } = M.param
  const S = new NewtonState(M)
  let step: NewtonStep | null = null
  let dmax = 1
  let pin = -1
  const Ist: number[] = []
  for (let it = 0; it < niglob; it++) {
    S.set_order()
    S.load()
    S.march(true)
    const Rnorm = S.residual(get_ueinv(M), pin >= 0)
    S.store()
    M.glob.hist.push(Rnorm)
    if (!Number.isFinite(Rnorm))
      return false
    if (Rnorm < rtol || (dmax < 1e-9 && Rnorm < 1e-7)) {
      M.glob.conv = true
      break
    }

    step = S.solve(pin >= 0)
    if (!step || !step.dU.every(Number.isFinite))
      return false
    const { dU, dxt } = step
    let w = step_limit(S.U, dU, S.turb, 1)
    dmax = 1
    if (w === 1) {
      dmax = 0
      for (let i = 0; i < S.n; i++)
        dmax = Math.max(dmax, Math.abs(dU[4 * i] / S.U[4 * i]), Math.abs(dU[4 * i + 1] / S.U[4 * i + 1]))
    }
    if (it > 15 && dmax > 1e-3)
      w *= it % 10 < 5 ? 0.6 : 0.9 // break limit cycles
    S.step(dU, dxt[0], dxt[2], w)
    move_stag(M, pin)
    // The discrete equations have a small jump when the stagnation point crosses a node. If the solution
    // lies on it, the stagnation panel alternates forever: hold the stagnation point at the node, whose ue
    // then follows from stagnation-point flow.
    Ist.push(M.isol.Istag)
    if (pin < 0 && it > 6) {
      const L = Ist.slice(-5)
      if (L[0] === L[2] && L[2] === L[4] && L[1] === L[3] && Math.abs(L[0] - L[1]) === 1)
        pin = Math.max(L[0], L[1])
      else
        pin = M.isol.onnode
      if (pin >= 0)
        move_stag(M, pin)
    }
  }
  if (M.glob.conv) {
    store_transition(M, S)
    M.glob.alpha = M.oper.alpha
    if (step) {
      const { dUa, dxt } = step
      const n = S.n
      const rad = Math.PI / 180
      M.glob.dUda = new Float64Array(4 * n)
      for (let i = 0; i < n; i++)
        for (let k = 0; k < 4; k++) M.glob.dUda[k * n + S.ord[i]] = dUa[4 * i + k] * rad

      M.glob.dxda = Float64Array.of(dxt[1] * rad, dxt[3] * rad)
    }
  }
  return M.glob.conv
}

// Stores xi and x/c transition locations; the trailing edge if laminar
function store_transition(M: Mfoil, S: NewtonState): void {
  const { s, x, N } = M.foil
  for (let si = 0; si < 2; si++) {
    const xt = S.xt[si] < 0 ? M.isol.xi[si === 0 ? 0 : N - 1] : S.xt[si]
    M.vsol.Xt[2 * si] = xt
    const st = M.isol.sstag + (si === 0 ? -xt : xt)
    let i = 0
    while (i < N - 2 && s[i + 1] < st) i++
    const f = Math.min(Math.max((st - s[i]) / (s[i + 1] - s[i]), 0), 1)
    M.vsol.Xt[2 * si + 1] = x[i] + f * (x[i + 1] - x[i])
  }
}
