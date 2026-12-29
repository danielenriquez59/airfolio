// Boundary-layer march and residual assembly of nfoil.py (references/nfoil/nfoil.py, MIT licence; full
// notice in geometry.ts). Forced transition is not ported.
//
// States U [n x 4] are flat row-major in march order (lower surface, upper surface, wake), with ds
// including the wake gap; nl, nu, nw are the station counts of the three.

import { CTEQ, HK, HKW, MU0, NCRIT, RHO0, blvar, kinematics, newV, pmax, pmin } from './closures.ts'
import { bldif, ctau_init, first_crossing, gauss, interval_amp, transition } from './residuals.ts'

const clamp = (v: number, lo: number, hi: number) => pmin(pmax(v, lo), hi)

const o4 = new Float64Array(4)
const Vs = newV()
const Vk = newV()
const Ust = new Float64Array(4)
const ws = new Float64Array(10)
const R3 = new Float64Array(3)
const B1 = new Float64Array(12)
const B2 = new Float64Array(12)
const Rx = new Float64Array(6)

// Stagnation state extrapolated from the first two nodes. w: weights and derivatives
// [w1, w2, wk1, wk2, dK/dx1, dK/dx2, w1x1, w1x2, w2x1, w2x2]
export function stag_state(U1: Float64Array, U2: Float64Array, x1: number, x2: number, U: Float64Array, w: Float64Array): number {
  const dx = x2 - x1
  const rx = x2 / x1
  const xst = 1e-6
  const w1 = x2 / dx
  const w2 = -x1 / dx
  const k1 = rx / dx
  const k2 = -1 / (rx * dx)
  const k1x1 = -rx / x1 / dx + k1 / dx
  const k1x2 = 1 / (x1 * dx) - k1 / dx
  const k2x1 = -k2 * (-1 / x1 - 1 / dx)
  const k2x2 = -k2 * (1 / x2 + 1 / dx)
  for (let i = 0; i < 3; i++) U[i] = w1 * U1[i] + w2 * U2[i]
  U[3] = (k1 * U1[3] + k2 * U2[3]) * xst
  w[0] = w1
  w[1] = w2
  w[2] = k1 * xst
  w[3] = k2 * xst
  w[4] = (k1x1 * U1[3] + k2x1 * U2[3]) * xst
  w[5] = (k1x2 * U1[3] + k2x2 * U2[3]) * xst
  w[6] = w1 / dx
  w[7] = -w1 / dx + 1 / dx
  w[8] = w2 / dx - 1 / dx
  w[9] = -w2 / dx
  return xst
}

// Keeps Hk above its physical minimum by raising delta*
function limit_Hk(u: Float64Array, gap: number, wake: boolean, P: Float64Array, V: Float64Array): void {
  const lim = wake ? HKW : 1.02
  kinematics(V, u[0], u[1] - gap, u[3], P)
  if (V[HK] < lim)
    u[1] += (lim - V[HK]) / V[HK + 2]
}

// Similarity + first interval: 6 equations in the states of the first two nodes. J [6 x 8], Rx6 [6]:
// d/d(sstag); V2 is left with the laminar secondary variables of the second node
export function pair_system(U1: Float64Array, U2: Float64Array, x1: number, x2: number, P: Float64Array, R6: Float64Array, J: Float64Array, Rx6: Float64Array, V1: Float64Array, V2: Float64Array, sgn: number): void {
  const w = ws
  const xst = stag_state(U1, U2, x1, x2, Ust, w)
  blvar(Vs, Ust[0], Ust[1], Ust[2], Ust[3], false, false, P)
  bldif(R3, B1, B2, Rx, Vs, Vs, Ust, Ust, xst, xst, 0, 0, false, false, true, P)
  for (let i = 0; i < 3; i++) {
    R6[i] = R3[i]
    let rx = 0
    for (let k = 0; k < 4; k++) {
      const a = B1[4 * i + k] + B2[4 * i + k]
      if (k < 3) {
        J[8 * i + k] = a * w[0]
        J[8 * i + 4 + k] = a * w[1]
        rx += a * (U1[k] * (w[6] + w[7]) + U2[k] * (w[8] + w[9]))
      }
      else {
        J[8 * i + 3] = a * w[2]
        J[8 * i + 7] = a * w[3]
        rx += a * (w[4] + w[5])
      }
    }
    Rx6[i] = sgn * rx
  }
  blvar(V1, U1[0], U1[1], U1[2], U1[3], false, false, P)
  blvar(V2, U2[0], U2[1], U2[2], U2[3], false, false, P)
  bldif(R3, B1, B2, Rx, V1, V2, U1, U2, x1, x2, 0, 0, false, false, false, P)
  for (let i = 0; i < 3; i++) {
    R6[3 + i] = R3[i]
    for (let k = 0; k < 4; k++) {
      J[8 * (3 + i) + k] = B1[4 * i + k]
      J[8 * (3 + i) + 4 + k] = B2[4 * i + k]
    }
    Rx6[3 + i] = sgn * (Rx[2 * i] + Rx[2 * i + 1])
  }
}

const V1 = newV()
const V2 = newV()
const R = new Float64Array(6)
const A1 = new Float64Array(12)
const A2 = new Float64Array(12)
const R4 = new Float64Array(4)
const T1 = new Float64Array(16)
const T2 = new Float64Array(20)
const Tx = new Float64Array(8)
const S4 = new Float64Array(25)
const b4 = new Float64Array(5)
const S6 = new Float64Array(36)
const J = new Float64Array(48)
const Rx6 = new Float64Array(6)
const Ua = new Float64Array(4)
const Ub = new Float64Array(4)
const Uold = new Float64Array(4)

// Marches the boundary layers and the wake, station by station; returns the number of stations that
// failed to converge.
//   U, turb : states and turbulent flags, modified in place
//   mixed   : false = start-up from a given ue (direct, or prescribed Hk past separation); true = sweep
//             that satisfies all BL equations while staying close to the current ue-Hk (XFOIL's
//             quasi-normal relation)
//   xt [2]  : transition locations (xi), or -1 if laminar to the TE; on input, the current estimates
//   lim     : output flags of wake stations held at the lower limit of Hk, where the equations have no
//             solution (thick bases at high Re)
export function march(U: Float64Array, xi: Float64Array, gap: Float64Array, turb: Uint8Array, nl: number, nu: number, nw: number, hTE: number, P: Float64Array, mixed: boolean, xt: Float64Array, lim: Uint8Array): number {
  const row = (j: number) => U.subarray(4 * j, 4 * j + 4)
  let nfail = 0
  for (let si = 0; si < 3; si++) {
    const wake = si === 2
    const o = si === 0 ? 0 : si === 1 ? nl : nl + nu
    const n = si === 0 ? nl : si === 1 ? nu : nw
    let tb = wake
    let xg = -1
    let i0: number
    const Uo = row(o)
    if (!wake) {
      if (mixed)
        xg = xt[si]
      xt[si] = -1
      const Uo1 = row(o + 1)
      if (!mixed) {
        // Thwaites estimate at the first two stations
        const K = Uo[3] / xi[o]
        const th = Math.sqrt(0.45 * (P[MU0] / P[RHO0]) / (6 * K))
        for (const u of [Uo, Uo1]) {
          u[0] = th
          u[1] = 2.2 * th
          u[2] = 0
        }
      }
      let ok = false
      for (let it = 0; it < 30; it++) {
        pair_system(Uo, Uo1, xi[o], xi[o + 1], P, R, J, Rx6, V1, V2, 1)
        for (let i = 0; i < 6; i++) {
          for (let k = 0; k < 3; k++) {
            S6[6 * i + k] = J[8 * i + k]
            S6[6 * i + 3 + k] = J[8 * i + 4 + k]
          }
          R[i] = -R[i]
        }
        if (!gauss(S6, R, 6, 6))
          break
        let dm = 0
        for (let i = 0; i < 2; i++) {
          for (let k = 0; k < 2; k++) dm = pmax(dm, Math.abs(R[3 * i + k] / U[4 * (o + i) + k]))
          dm = pmax(dm, Math.abs(R[3 * i + 2]) / 10)
        }
        const w = dm > 0.3 ? 0.3 / dm : 1
        for (let i = 0; i < 2; i++)
          for (let k = 0; k < 3; k++) U[4 * (o + i) + k] += w * R[3 * i + k]

        if (dm < 1e-8) {
          ok = true
          break
        }
        if (!(dm < 1e10))
          break
      }
      if (!ok)
        nfail++
      blvar(V1, Uo1[0], Uo1[1], Uo1[2], Uo1[3], false, false, P)
      turb[o] = 0
      turb[o + 1] = 0
      i0 = 2
    }
    else {
      // first wake station: sums of the two trailing-edge states
      const Ul = row(nl - 1)
      const Uu = row(nl + nu - 1)
      let cl = Ul[2]
      let cu = Uu[2]
      if (!turb[nl - 1]) {
        blvar(V2, Ul[0], Ul[1], 0.03, Ul[3], true, false, P)
        ctau_init(V2, P, o4)
        cl = o4[0]
      }
      if (!turb[nl + nu - 1]) {
        blvar(V2, Uu[0], Uu[1], 0.03, Uu[3], true, false, P)
        ctau_init(V2, P, o4)
        cu = o4[0]
      }
      Uo[0] = Ul[0] + Uu[0]
      Uo[1] = Ul[1] + Uu[1] + hTE
      Uo[2] = (cl * Ul[0] + cu * Uu[0]) / Uo[0]
      turb[o] = 1
      blvar(V1, Uo[0], Uo[1] - gap[o], Uo[2], Uo[3], true, true, P)
      i0 = 1
    }

    let sens = 0
    let u = row(o + i0 - 1)
    for (let i = i0; i < n; i++) {
      const j = o + i
      const up = u // previous station
      u = row(j)
      lim[j] = 0
      let nlow = 0
      const x1 = xi[j - 1]
      const x2 = xi[j]
      const g1 = gap[j - 1]
      const g2 = gap[j]
      const dx = x2 - x1
      for (let k = 0; k < 4; k++) Ua[k] = up[k]
      Ua[1] -= g1
      const was_turb = turb[j] === 1
      const ue = u[3]
      if (!mixed) {
        for (let k = 0; k < 3; k++) u[k] = up[k]
        u[1] += g2 - g1
      }
      limit_Hk(u, g2, wake, P, V2)
      for (let k = 0; k < 4; k++) Uold[k] = u[k]
      kinematics(V2, u[0], u[1] - g2, u[3], P)
      const Hk0 = V2[HK]
      let Hkref = Hk0
      const uref = u[3]
      let isct = tb || (mixed && was_turb)
      let tran = !tb && mixed && was_turb && xg > x1 && xg <= x2
      let wt = tran ? (xg - x1) / dx : -1
      const near = tran || (xg > x2 && xg < 2 * x2 - x1)
      let nflip = 0
      let nout = 0
      if (!isct)
        u[2] = up[2]
      let direct = true
      let Hktgt = 0
      let dm = 1
      let xtr = 0
      let ok = false
      for (let it = 0; it < 40; it++) {
        for (let k = 0; k < 4; k++) Ub[k] = u[k]
        Ub[1] -= g2
        if (!tb) {
          if (!tran) {
            blvar(V2, Ub[0], Ub[1], 0, Ub[3], false, false, P)
            interval_amp(V1, Ua, V2, Ub, dx, P, o4)
            tran = o4[1] === 1
          }
          // a station that has just become laminar takes the upstream Hk as reference, unless
          // transition has merely crossed the node
          Hkref = (was_turb && !tran && !near) ? V1[HK] : Hk0
          if (tran) {
            if (wt < 0) {
              wt = first_crossing(V1, Ua, Ub, dx, P)
              if (wt < 0)
                wt = 1
              wt = clamp(wt, 1e-6, 1 - 1e-6)
            }
            if (!isct) {
              blvar(V2, Ub[0], Ub[1], 0.03, Ub[3], true, false, P)
              ctau_init(V2, P, o4)
              u[2] = Ub[2] = o4[0]
              isct = true
            }
            blvar(V2, Ub[0], Ub[1], Ub[2], Ub[3], true, false, P)
            xtr = x1 + wt * dx
            transition(R4, T1, T2, Tx, V1, V2, Ua, Ub, x1, x2, xtr, P)
            for (let a = 0; a < 3; a++) {
              R[a] = R4[a]
              for (let k = 0; k < 4; k++) A2[4 * a + k] = T2[5 * a + k]
            }
          }
          else {
            isct = false
            u[2] = Ub[2] = o4[0]
            bldif(R, A1, A2, Rx, V1, V2, Ua, Ub, x1, x2, 0, 0, false, false, false, P)
          }
        }
        else {
          blvar(V2, Ub[0], Ub[1], Ub[2], Ub[3], true, wake, P)
          bldif(R, A1, A2, Rx, V1, V2, Ua, Ub, x1, x2, g1, g2, true, wake, false, P)
          if (lim[j]) {
            R[1] = V2[HK] - HKW
            for (let k = 0; k < 4; k++) A2[4 + k] = V2[HK + k + 1]
          }
        }
        const nq = tran ? 5 : 4 // xt is an unknown at the transition station
        if (mixed) {
          // sensitivity of ue to Hk along the BL characteristic
          for (let a = 0; a < 3; a++) {
            for (let k = 0; k < 4; k++) S4[5 * a + k] = A2[4 * a + k]
            b4[a] = 0
          }
          for (let k = 0; k < 4; k++) S4[15 + k] = V2[HK + k + 1]
          b4[3] = 1
          if (tran) {
            for (let a = 0; a < 3; a++) S4[5 * a + 4] = T2[5 * a + 4]
            for (let k = 0; k < 5; k++) S4[20 + k] = T2[15 + k]
            S4[19] = 0
            b4[4] = 0
          }
          if (gauss(S4, b4, nq, 5) && it < 15) {
            const sn = 1000 * b4[3] * Hkref / uref
            sens = it < 5 ? sn : 0.5 * (sens + sn)
          }
        }
        for (let a = 0; a < 3; a++) {
          for (let k = 0; k < 4; k++) S4[5 * a + k] = A2[4 * a + k]
          b4[a] = -R[a]
        }
        for (let k = 0; k < 4; k++) S4[15 + k] = 0
        if (tran) {
          for (let a = 0; a < 3; a++) S4[5 * a + 4] = T2[5 * a + 4]
          for (let k = 0; k < 5; k++) S4[20 + k] = T2[15 + k]
          S4[19] = 0
          b4[4] = -R4[3]
        }
        if (mixed) {
          if (lim[j]) {
            S4[18] = 1 / uref
            b4[3] = 1 - u[3] / uref
          }
          else {
            for (let k = 0; k < 4; k++) S4[15 + k] = V2[HK + k + 1] * Hkref
            S4[18] += sens / uref
            b4[3] = -Hkref * (V2[HK] - Hkref) - sens * (u[3] / uref - 1)
          }
        }
        else if (direct || lim[j]) {
          S4[18] = 1
          b4[3] = 0
        }
        else {
          for (let k = 0; k < 4; k++) S4[15 + k] = V2[HK + k + 1]
          b4[3] = Hktgt - V2[HK]
        }
        if (!gauss(S4, b4, nq, 5))
          break
        dm = pmax(pmax(Math.abs(b4[0] / u[0]), Math.abs(b4[1] / u[1])), Math.abs(b4[3] / u[3]))
        if (isct)
          dm = pmax(dm, Math.abs(b4[2] / u[2]) * (mixed ? 0.1 : 1))
        const dw = tran ? b4[4] / dx : 0
        if (tran)
          dm = pmax(dm, Math.abs(dw))
        if (!(dm < 1e12))
          break
        const w = dm > 0.3 ? 0.3 / dm : 1
        if (!mixed && direct) {
          const Hmax = (tb || tran) ? 2.5 : 3.8
          kinematics(V2, u[0] + w * b4[0], u[1] + w * b4[1] - g2, u[3], P)
          if (V2[HK] > Hmax || it > 15) {
            // separation: prescribe a plausible Hk instead of ue
            direct = false
            const H1 = V1[HK]
            const r = dx / Ua[0]
            if (wake) {
              const c = 0.03 * r
              Hktgt = H1
              for (let q = 0; q < 6; q++) {
                const h = Hktgt - 1
                Hktgt -= (Hktgt + c * h * h * h - H1) / (1 + 3 * c * h * h)
              }
              Hktgt = pmax(Hktgt, 1.01)
            }
            else {
              if (tran)
                Hktgt = H1 + (0.03 * (xtr - x1) - 0.15 * (x2 - xtr)) / Ua[0]
              else
                Hktgt = tb ? H1 - 0.15 * r : H1 + 0.03 * r
              Hktgt = pmax(Hktgt, Hmax)
            }
            if (it > 15) {
              u[0] = up[0]
              u[1] = up[1] + g2 - g1
              u[3] = ue
            }
            continue
          }
        }
        u[0] += w * b4[0]
        u[1] += w * b4[1]
        u[3] += w * b4[3]
        if (isct)
          u[2] = clamp(u[2] + w * b4[2], 1e-7, 0.3)
        limit_Hk(u, g2, wake, P, V2)
        if (wake && mixed && !lim[j]) {
          if (V2[HK] <= HKW)
            nlow++
          if (nlow > 6) {
            lim[j] = 1
            continue
          }
        }
        if (tran) {
          wt += w * dw
          if (wt >= 1) {
            // transition leaves through the downstream node: back to laminar
            nout++
            if (nout > 2 && nflip < 3) {
              tran = false
              nflip++
              nout = 0
              wt = -1
            }
          }
          if (wt !== -1)
            wt = clamp(wt, 1e-6, 1 - 1e-6)
        }
        if (dm < 1e-8) {
          ok = true
          break
        }
      }
      if (!ok) {
        nfail++
        if (mixed && tran && was_turb && xg > x1 && xg < x2) {
          // no solution near the current ue-Hk: leave it to the coupled Newton step
          for (let k = 0; k < 4; k++) u[k] = Uold[k]
          wt = (xg - x1) / dx
        }
        else if (!(dm < 0.1)) {
          // unusable: extrapolate (start-up) or keep the previous state (sweep)
          if (mixed && isct === was_turb) {
            for (let k = 0; k < 4; k++) u[k] = Uold[k]
          }
          else {
            if (wake) {
              const q = dx / (10 * up[1])
              u[0] = up[0]
              u[1] = (up[1] + u[0] * q) / (1 + q)
            }
            else {
              const r = Math.sqrt(x2 / x1)
              u[0] = up[0] * r
              u[1] = up[1] * r
            }
            u[3] = Uold[3]
            if (tb)
              u[2] = up[2]
            else if (isct)
              u[2] = 0.05
          }
        }
      }
      for (let k = 0; k < 4; k++) Ub[k] = u[k]
      Ub[1] -= g2
      if (!tb && !tran && !ok) {
        blvar(V2, Ub[0], Ub[1], 0, Ub[3], false, false, P)
        interval_amp(V1, Ua, V2, Ub, dx, P, o4)
        u[2] = o4[1] === 1 ? P[NCRIT] - 1e-6 : o4[0]
      }
      if (tran) {
        tb = true
        xt[si] = x1 + wt * dx
      }
      turb[j] = tb ? 1 : 0
      blvar(V1, Ub[0], Ub[1], tb ? u[2] : 0, Ub[3], tb, wake, P)
    }
  }
  return nfail
}

// Boundary-layer residuals and Jacobians at every station, and the equations of the transition
// intervals. Arrays of n stations, flat row-major:
//   R [n x 3]: residual;  A, B [n x 3 x 4]: d/dU[j], d/dU[j-1];  C [n x 3]: d/d(sstag)
//   Jp [2 x 6 x 8]: Jacobian of the first two stations of each surface
//   B, Bu [3 x 4] at the first wake station: d/dU at the lower/upper trailing edge
//   jt [2]: transition stations (-1 if none), whose systems, including xt and the amplification
//   equation, are Rt [2 x 4], At [2 x 4 x 5], Bt [2 x 4 x 4], Ct [2 x 4]
export interface BLSystem {
  R: Float64Array
  A: Float64Array
  B: Float64Array
  C: Float64Array
  Jp: Float64Array
  Bu: Float64Array
  jt: Int32Array
  Rt: Float64Array
  At: Float64Array
  Bt: Float64Array
  Ct: Float64Array
}

export function newBLSystem(n: number): BLSystem {
  return {
    R: new Float64Array(3 * n),
    A: new Float64Array(12 * n),
    B: new Float64Array(12 * n),
    C: new Float64Array(3 * n),
    Jp: new Float64Array(96),
    Bu: new Float64Array(12),
    jt: new Int32Array(2),
    Rt: new Float64Array(8),
    At: new Float64Array(40),
    Bt: new Float64Array(32),
    Ct: new Float64Array(8),
  }
}

const R6 = new Float64Array(6)

export function assemble(U: Float64Array, xi: Float64Array, gap: Float64Array, turb: Uint8Array, nl: number, nu: number, nw: number, hTE: number, P: Float64Array, S: BLSystem, xt: Float64Array, lim: Uint8Array): void {
  const { R, A, B, C, Bu } = S
  let Va = V1
  let Vb = V2
  for (let si = 0; si < 3; si++) {
    const wake = si === 2
    const o = si === 0 ? 0 : si === 1 ? nl : nl + nu
    const n = si === 0 ? nl : si === 1 ? nu : nw
    const sg = si === 0 ? 1 : -1
    let i0: number
    if (wake) {
      const jl = nl - 1
      const ju = nl + nu - 1
      const thl = U[4 * jl]
      const thu = U[4 * ju]
      const ts = thl + thu
      const cs = [0, 0]
      const Bo = B.subarray(12 * o, 12 * o + 12)
      for (let q = 0; q < 2; q++) {
        const j = q === 0 ? jl : ju
        const D = q === 0 ? Bo : Bu
        const f = -U[4 * j] / ts
        D.fill(0)
        D[0] = -1
        D[5] = -1
        if (turb[j]) {
          cs[q] = U[4 * j + 2]
          D[10] = f
        }
        else {
          blvar(V2, U[4 * j], U[4 * j + 1], 0.03, U[4 * j + 3], true, false, P)
          ctau_init(V2, P, o4)
          cs[q] = o4[0]
          for (let k = 0; k < 4; k++) D[8 + k] = f * (o4[1] * V2[CTEQ + k + 1] + o4[2] * V2[HK + k + 1])
        }
      }
      const ct = (cs[0] * thl + cs[1] * thu) / ts
      Bo[8] -= (cs[0] - ct) / ts
      Bu[8] -= (cs[1] - ct) / ts
      R[3 * o] = U[4 * o] - ts
      R[3 * o + 1] = U[4 * o + 1] - (U[4 * jl + 1] + U[4 * ju + 1] + hTE)
      R[3 * o + 2] = U[4 * o + 2] - ct
      for (let a = 0; a < 3; a++) {
        for (let k = 0; k < 4; k++) A[12 * o + 4 * a + k] = a === k ? 1 : 0
        C[3 * o + a] = 0
      }
      i0 = 1
    }
    else {
      S.jt[si] = -1
      pair_system(U.subarray(4 * o, 4 * o + 4), U.subarray(4 * o + 4, 4 * o + 8), xi[o], xi[o + 1], P, R6, S.Jp.subarray(48 * si, 48 * si + 48), Rx6, V1, V2, sg)
      R.set(R6, 3 * o)
      C.set(Rx6, 3 * o)
      i0 = 2
    }
    for (let k = 0; k < 4; k++) Ua[k] = U[4 * (o + i0 - 1) + k]
    Ua[1] -= gap[o + i0 - 1]
    blvar(Va, Ua[0], Ua[1], Ua[2], Ua[3], wake, wake, P)
    for (let i = i0; i < n; i++) {
      const j = o + i
      const x1 = xi[j - 1]
      const x2 = xi[j]
      for (let k = 0; k < 4; k++) Ub[k] = U[4 * j + k]
      Ub[1] -= gap[j]
      blvar(Vb, Ub[0], Ub[1], Ub[2], Ub[3], turb[j] === 1, wake, P)
      if (turb[j] && !turb[j - 1]) {
        const dx = x2 - x1
        S.jt[si] = j
        xt[si] = clamp(xt[si], x1 + 1e-6 * dx, x2 - 1e-6 * dx)
        transition(R4, T1, T2, Tx, Va, Vb, Ua, Ub, x1, x2, xt[si], P)
        S.Rt.set(R4, 4 * si)
        S.Bt.set(T1, 16 * si)
        S.At.set(T2, 20 * si)
        for (let a = 0; a < 4; a++) S.Ct[4 * si + a] = sg * (Tx[2 * a] + Tx[2 * a + 1])
        for (let a = 0; a < 3; a++) R[3 * j + a] = R4[a]
      }
      else {
        bldif(R3, B1, B2, Rx, Va, Vb, Ua, Ub, x1, x2, gap[j - 1], gap[j], turb[j] === 1, wake, false, P)
        R.set(R3, 3 * j)
        B.set(B1, 12 * j)
        A.set(B2, 12 * j)
        for (let a = 0; a < 3; a++) C[3 * j + a] = sg * (Rx[2 * a] + Rx[2 * a + 1])
        if (lim[j]) { // Hk at its limit instead of the shape parameter equation
          R[3 * j + 1] = Vb[HK] - HKW
          C[3 * j + 1] = 0
          for (let k = 0; k < 4; k++) {
            A[12 * j + 4 + k] = Vb[HK + k + 1]
            B[12 * j + 4 + k] = 0
          }
        }
      }
      const t = Va
      Va = Vb
      Vb = t
      for (let k = 0; k < 4; k++) Ua[k] = Ub[k]
    }
  }
}

// Under-relaxation factor (same limits as XFOIL)
export function step_limit(U: Float64Array, dU: Float64Array, turb: Uint8Array, w: number): number {
  for (let j = 0; j < turb.length; j++) {
    const i = 4 * j
    for (let k = 0; k < 4; k++) {
      let q: number
      if (k === 0)
        q = turb[j] ? dU[i + 2] / U[i + 2] : dU[i + 2] / 10
      else if (k < 3)
        q = dU[i + k - 1] / U[i + k - 1]
      else
        q = Math.abs(dU[i + 3]) / 0.25
      if (w * q > 1.5)
        w = 1.5 / q
      if (w * q < -0.5)
        w = -0.5 / q
    }
  }
  return w
}

export function apply_step(U: Float64Array, dU: Float64Array, w: number, turb: Uint8Array, gap: Float64Array, nf: number, P: Float64Array): void {
  for (let j = 0; j < turb.length; j++) {
    const u = U.subarray(4 * j, 4 * j + 4)
    for (let k = 0; k < 4; k++) u[k] += w * dU[4 * j + k]
    if (turb[j])
      u[2] = clamp(u[2], 1e-7, 0.25)
    limit_Hk(u, gap[j], j >= nf, P, Vk)
  }
}
