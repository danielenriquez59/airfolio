// Boundary-layer residual kernels and small dense eliminations of nfoil.py
// (references/nfoil/nfoil.py, MIT licence; full notice in geometry.ts). Forced transition is not ported.
//
// A station state is U = [th, ds, sa, ue] (sa: amplification n if laminar, sqrt(ctau) if turbulent; ds
// without the wake gap in these kernels). Matrices are flat row-major with the row length given in the
// comments. Scratch arrays are module-level: the kernels do not allocate.

import { CDI, CF, CTAUC, CTAUE, CTEQ, CUQ, DE, DLR, GA, GAM, GB, GC, H, HK, HS, HSS, M2, NCRIT, RET, UK, US, amp_rate, blvar, cf_lam, cf_turb, kinematics, newV, pmax, shear_lag } from './closures.ts'

const W = newV()
const c4 = new Float64Array(4)
const am = new Float64Array(9)

// Residuals R (momentum, shape, amplification/lag) over an interval; A1, A2 [3 x 4]: d/dU1, d/dU2;
// Rx [3 x 2]: d/d(x1, x2); g1, g2: wake gaps
export function bldif(R: Float64Array, A1: Float64Array, A2: Float64Array, Rx: Float64Array, V1: Float64Array, V2: Float64Array, U1: Float64Array, U2: Float64Array, x1: number, x2: number, g1: number, g2: number, turb: boolean, wake: boolean, simi: boolean, P: Float64Array): void {
  const th1 = U1[0]
  const th2 = U2[0]
  const Hk1 = V1[HK]
  const Hk2 = V2[HK]
  // upwinding weight
  const C = (wake ? 1 : 5) / (Hk2 * Hk2)
  const la = Math.log(Math.abs((Hk2 - 1) / (Hk1 - 1)))
  let ls = la * la
  let dl = 2 * la
  if (ls > 15) {
    ls = 15
    dl = 0
  }
  const ex = 0.5 * Math.exp(-ls * C)
  const upw = 1 - ex
  const upw1 = -ex * C * dl / (Hk1 - 1) // d/dHk1
  const upw2 = ex * (C * dl / (Hk2 - 1) - 2 * ls * C / Hk2) // d/dHk2
  const um = 1 - upw

  const Hs1 = V1[HS]
  const Hs2 = V2[HS]
  const uk1 = V1[UK]
  const uk2 = V2[UK]
  let thlog = 0
  let hslog = 0
  let uelog = 1
  let xlog = 1
  let dd = 0
  let dx = 0.5 * (x1 + x2)
  let dx1 = 0.5
  let dx2 = 0.5
  if (!simi) {
    thlog = Math.log(th2 / th1)
    hslog = Math.log(Hs2 / Hs1)
    uelog = Math.log(uk2 / uk1)
    xlog = Math.log(x2 / x1)
    dd = 1
    dx = x2 - x1
    dx1 = -1
    dx2 = 1
  }
  const ha = 0.5 * (V1[H] + V2[H])
  const hw1 = g1 / th1
  const hw2 = g2 / th2
  const hw = 0.5 * (hw1 + hw2)
  const ma = 0.5 * (V1[M2] + V2[M2])

  // midpoint skin friction: closure at the averaged state
  let cfm = 0
  if (!wake) {
    kinematics(W, 0.5 * (th1 + th2), 0.5 * (U1[1] + U2[1]), 0.5 * (U1[3] + U2[3]), P)
    const Hka = pmax(W[HK], 1.05)
    if (turb) {
      cf_turb(Hka, W[RET], W[M2], P[GAM], c4)
    }
    else {
      cf_lam(Hka, W[RET], c4)
      c4[3] = 0
    }
    cfm = c4[0]
    for (let k = 1; k < 5; k++) W[CF + k] = 0.5 * (c4[1] * W[HK + k] + c4[2] * W[RET + k] + c4[3] * W[M2 + k])
  }
  const xa = 0.5 * (x1 + x2)
  const ta = 0.5 * (th1 + th2)
  const cf1 = V1[CF]
  const cf2 = V2[CF]
  const r1 = x1 / th1
  const r2 = x2 / th2
  const ra = xa / ta
  const cfx = 0.5 * cfm * ra + 0.25 * (cf1 * r1 + cf2 * r2)

  // momentum
  let b = 2 + ha + hw - ma
  R[0] = thlog + b * uelog - 0.5 * xlog * cfx
  const z = -0.5 * xlog
  for (let k = 0; k < 4; k++) {
    A1[k] = 0.5 * uelog * (V1[H + k + 1] - V1[M2 + k + 1]) + 0.25 * z * r1 * V1[CF + k + 1]
    A2[k] = 0.5 * uelog * (V2[H + k + 1] - V2[M2 + k + 1]) + 0.25 * z * r2 * V2[CF + k + 1]
    if (!wake) {
      const a = 0.5 * z * ra * W[CF + k + 1]
      A1[k] += a
      A2[k] += a
    }
  }
  const c = -0.25 * z * cfm * ra / ta
  A1[0] += -dd / th1 - 0.25 * z * cf1 * r1 / th1 + c - 0.5 * uelog * hw1 / th1
  A2[0] += dd / th2 - 0.25 * z * cf2 * r2 / th2 + c - 0.5 * uelog * hw2 / th2
  A1[3] -= dd * b * V1[UK + 4] / uk1
  A2[3] += dd * b * V2[UK + 4] / uk2
  Rx[0] = dd * 0.5 * cfx / x1 + z * 0.25 * (cf1 / th1 + cfm / ta)
  Rx[1] = -dd * 0.5 * cfx / x2 + z * 0.25 * (cf2 / th2 + cfm / ta)

  // shape parameter
  const q1 = (0.5 * cf1 - V1[CDI]) * r1
  const q2 = (0.5 * cf2 - V2[CDI]) * r2
  const hsa = 0.5 * (Hs1 + Hs2)
  const hca = 0.5 * (V1[HSS] + V2[HSS])
  b = 2 * hca / hsa + 1 - ha - hw
  const q = um * q1 + upw * q2
  R[1] = hslog + b * uelog + xlog * q
  {
    const zu = xlog * (q2 - q1)
    const zh = -hca * uelog / (hsa * hsa)
    const zc = uelog / hsa
    for (let k = 0; k < 4; k++) {
      A1[4 + k] = (zh - dd / Hs1) * V1[HS + k + 1] + zc * V1[HSS + k + 1] - 0.5 * uelog * V1[H + k + 1]
        + zu * upw1 * V1[HK + k + 1] + xlog * um * r1 * (0.5 * V1[CF + k + 1] - V1[CDI + k + 1])
      A2[4 + k] = (zh + dd / Hs2) * V2[HS + k + 1] + zc * V2[HSS + k + 1] - 0.5 * uelog * V2[H + k + 1]
        + zu * upw2 * V2[HK + k + 1] + xlog * upw * r2 * (0.5 * V2[CF + k + 1] - V2[CDI + k + 1])
    }
  }
  A1[4] += -xlog * um * q1 / th1 + 0.5 * uelog * hw1 / th1
  A2[4] += -xlog * upw * q2 / th2 + 0.5 * uelog * hw2 / th2
  A1[7] -= dd * b * V1[UK + 4] / uk1
  A2[7] += dd * b * V2[UK + 4] / uk2
  Rx[2] = -dd * q / x1 + xlog * um * q1 / x1
  Rx[3] = dd * q / x2 + xlog * upw * q2 / x2

  // amplification or shear lag
  if (simi) {
    R[2] = U1[2] + U2[2]
    for (let k = 8; k < 12; k++) {
      A1[k] = 0
      A2[k] = 0
    }
    A1[10] = 1
    A2[10] = 1
    Rx[4] = 0
    Rx[5] = 0
  }
  else if (!turb) {
    amp_rate(Hk1, V1[RET], th1, U1[2], Hk2, V2[RET], th2, U2[2], P, am)
    const a = am[0]
    R[2] = U2[2] - U1[2] - a * dx
    for (let k = 0; k < 4; k++) {
      A1[8 + k] = -dx * (am[1] * V1[HK + k + 1] + am[2] * V1[RET + k + 1])
      A2[8 + k] = -dx * (am[5] * V2[HK + k + 1] + am[6] * V2[RET + k + 1])
    }
    A1[8] -= dx * am[3]
    A2[8] -= dx * am[7]
    A1[10] = -1 - dx * am[4]
    A2[10] = 1 - dx * am[8]
    Rx[4] = a
    Rx[5] = -a
  }
  else {
    const s1 = U1[2]
    const s2 = U2[2]
    const sl = Math.log(s2 / s1)
    const s = um * s1 + upw * s2
    const ce1 = V1[CTEQ]
    const ce2 = V2[CTEQ]
    const ce = um * ce1 + upw * ce2
    const cf = um * cf1 + upw * cf2
    const Hk = um * Hk1 + upw * Hk2
    const Us = 0.5 * (V1[US] + V2[US])
    const Ra = 0.5 * (V1[RET] + V2[RET])
    const de = 0.5 * (V1[DE] + V2[DE])
    const da = 0.5 * (U1[1] + U2[1])
    const ald = wake ? P[DLR] : 1
    let hc = Hk - 1
    let hc_H = 1
    let hc_R = 0
    if (!wake) {
      hc = Hk - 1 - P[GC] / Ra
      hc_R = P[GC] / (Ra * Ra)
      if (hc < 0.01) {
        hc = 0.01
        hc_H = 0
        hc_R = 0
      }
    }
    const f = P[GA] * ald * Hk
    const hr = hc / f
    const hr_H = hc_H / f - hr / Hk
    const hr_R = hc_R / f
    const gd = 1 / (P[GB] * da)
    const uq = (0.5 * cf - hr * hr) * gd
    shear_lag(Hk, P, c4)
    const Kl = c4[0]
    const Kl_H = c4[1]
    const Cl = Kl / P[GB] / (1 + Us)
    const e = Cl * (ce - ald * s)
    const t = 2 * de
    R[2] = e * dx - t * sl + t * P[CUQ] * (uq * dx - uelog)
    const zq = t * P[CUQ] * dx
    const zcf = zq * 0.5 * gd
    const zhk = -2 * zq * hr * hr_H * gd + e * dx * Kl_H / Kl
    const zr = -zq * hr * hr_R * gd
    const zd = -0.5 * zq * uq / da
    const zce = Cl * dx
    const zs = -zce * ald
    const zus = -0.5 * e * dx / (1 + Us)
    const zde = P[CUQ] * (uq * dx - uelog) - sl
    const zu = zce * (ce2 - ce1) + zs * (s2 - s1) + zcf * (cf2 - cf1) + zhk * (Hk2 - Hk1)
    for (let k = 0; k < 4; k++) {
      A1[8 + k] = (zu * upw1 + um * zhk) * V1[HK + k + 1] + zde * V1[DE + k + 1] + zus * V1[US + k + 1]
        + um * (zce * V1[CTEQ + k + 1] + zcf * V1[CF + k + 1]) + zr * V1[RET + k + 1]
      A2[8 + k] = (zu * upw2 + upw * zhk) * V2[HK + k + 1] + zde * V2[DE + k + 1] + zus * V2[US + k + 1]
        + upw * (zce * V2[CTEQ + k + 1] + zcf * V2[CF + k + 1]) + zr * V2[RET + k + 1]
    }
    A1[9] += zd
    A2[9] += zd
    A1[10] += um * zs + t / s1
    A2[10] += upw * zs - t / s2
    A1[11] += t * P[CUQ] * V1[UK + 4] / uk1
    A2[11] -= t * P[CUQ] * V2[UK + 4] / uk2
    const ext = e + t * P[CUQ] * uq
    Rx[4] = ext * dx1
    Rx[5] = ext * dx2
  }
}

// sqrt(ctau) just after transition from turbulent secondary variables, as [ct, c, f] with
// ct_U = c * cteq_U + f * Hk_U
export function ctau_init(V: Float64Array, P: Float64Array, o: Float64Array): void {
  const a = V[HK] - 1
  const c = P[CTAUC] * Math.exp(-P[CTAUE] / a)
  o[0] = c * V[CTEQ]
  o[1] = c
  o[2] = c * P[CTAUE] / (a * a) * V[CTEQ]
}

// Solves the implicit amplification equation for n at the end of an interval: [n2, 1 if n reaches ncrit
// inside the interval]
export function interval_amp(V1: Float64Array, U1: Float64Array, V2: Float64Array, U2: Float64Array, dx: number, P: Float64Array, o: Float64Array): void {
  const nc = P[NCRIT]
  const n1 = U1[2]
  o[0] = nc
  o[1] = 1
  if (n1 >= nc)
    return
  amp_rate(V1[HK], V1[RET], U1[0], n1, V2[HK], V2[RET], U2[0], nc, P, am)
  if (nc - n1 - dx * am[0] <= 0)
    return
  let lo = n1
  let hi = nc
  let n = n1
  for (let it = 0; it < 60; it++) {
    amp_rate(V1[HK], V1[RET], U1[0], n1, V2[HK], V2[RET], U2[0], n, P, am)
    const f = n - n1 - dx * am[0]
    const fn = 1 - dx * am[8]
    if (f > 0)
      hi = n
    else
      lo = n
    if (Math.abs(f) < 1e-13 * (1 + Math.abs(n)))
      break
    let nn = fn !== 0 ? n - f / fn : 0.5 * (lo + hi)
    if (!(nn >= lo && nn <= hi))
      nn = 0.5 * (lo + hi)
    if (hi - lo < 1e-14)
      break
    n = nn
  }
  o[0] = n
  o[1] = 0
}

const Vg = newV()
const Ug = new Float64Array(4)

// ncrit - n at a fraction w of the interval, and its derivative w.r.t. w
function amp_gap(w: number, V1: Float64Array, U1: Float64Array, U2: Float64Array, dx: number, P: Float64Array, o: Float64Array): void {
  const nc = P[NCRIT]
  for (let k = 0; k < 4; k++) Ug[k] = (1 - w) * U1[k] + w * U2[k]
  kinematics(Vg, Ug[0], Ug[1], Ug[3], P)
  amp_rate(V1[HK], V1[RET], U1[0], U1[2], Vg[HK], Vg[RET], Ug[0], nc, P, am)
  let s = 0
  for (let k = 0; k < 4; k++) {
    if (k === 2)
      continue
    let g = am[5] * Vg[HK + k + 1] + am[6] * Vg[RET + k + 1]
    if (k === 0)
      g += am[7]
    s += g * (U2[k] - U1[k])
  }
  o[0] = nc - U1[2] - w * dx * am[0]
  o[1] = -dx * am[0] - w * dx * s
}

// Fraction of the interval at which the amplification first reaches ncrit; -1 if never. With a turbulent
// downstream state there can be several roots; always taking the first keeps transition continuous.
export function first_crossing(V1: Float64Array, U1: Float64Array, U2: Float64Array, dx: number, P: Float64Array): number {
  if (U1[2] >= P[NCRIT])
    return 0
  const n = 24
  let lo = 0
  let hi = -1
  for (let i = 1; i <= n; i++) {
    amp_gap(i / n, V1, U1, U2, dx, P, c4)
    if (c4[0] <= 0) {
      hi = i / n
      break
    }
    lo = i / n
  }
  if (hi < 0)
    return -1
  let w = 0.5 * (lo + hi)
  for (let it = 0; it < 60; it++) {
    amp_gap(w, V1, U1, U2, dx, P, c4)
    const f = c4[0]
    const fw = c4[1]
    if (f > 0)
      lo = w
    else
      hi = w
    if (Math.abs(f) < 1e-14 * P[NCRIT] || hi - lo < 1e-15)
      break
    let wn = fw !== 0 ? w - f / fw : 0.5 * (lo + hi)
    if (!(wn > lo && wn < hi))
      wn = 0.5 * (lo + hi)
    w = wn
  }
  return w
}

const Vl = newV()
const Vt = newV()
const Ut = new Float64Array(4)
const Utt = new Float64Array(4)
const Rt = new Float64Array(3)
const B1 = new Float64Array(12)
const B2 = new Float64Array(12)
const Bx = new Float64Array(6)
const gt = new Float64Array(4)
const dt = new Float64Array(4)

// Equations over the interval that contains transition, with its location xt as an additional unknown.
//   R [4]: momentum, shape, lag, ncrit - n(xt);  A1 [4 x 4]: d/dU1;  A2 [4 x 5]: d/d(U2, xt);
//   Rx [4 x 2]: d/d(x1, x2);  V1 laminar, V2 turbulent secondary variables
// Keeping xt avoids the singularity where the amplification equation alone has a double root in xt.
export function transition(R: Float64Array, A1: Float64Array, A2: Float64Array, Rx: Float64Array, V1: Float64Array, V2: Float64Array, U1: Float64Array, U2: Float64Array, x1: number, x2: number, xt: number, P: Float64Array): void {
  const dx = x2 - x1
  const nc = P[NCRIT]
  const w = (xt - x1) / dx
  const v = 1 - w
  for (let k = 0; k < 4; k++) {
    Ut[k] = v * U1[k] + w * U2[k]
    dt[k] = (U2[k] - U1[k]) / dx
  }
  Ut[2] = nc
  dt[2] = 0
  blvar(Vl, Ut[0], Ut[1], nc, Ut[3], false, false, P)
  // amplification
  amp_rate(V1[HK], V1[RET], U1[0], U1[2], Vl[HK], Vl[RET], Ut[0], nc, P, am)
  const lx = xt - x1
  const a0 = am[0]
  R[3] = nc - U1[2] - lx * a0
  let s = 0
  for (let k = 0; k < 4; k++) {
    let h = am[1] * V1[HK + k + 1] + am[2] * V1[RET + k + 1]
    let g = am[5] * Vl[HK + k + 1] + am[6] * Vl[RET + k + 1]
    if (k === 0) {
      h += am[3]
      g += am[7]
    }
    if (k === 2) {
      h = am[4]
      g = 0
    }
    A1[12 + k] = -lx * (h + v * g)
    A2[15 + k] = -lx * w * g
    s += g * dt[k]
  }
  A1[14] -= 1
  A2[19] = -a0 - lx * s
  Rx[6] = a0 + lx * s * v
  Rx[7] = lx * s * w
  // laminar part (momentum, shape)
  bldif(R, A1, B2, Rx, V1, Vl, U1, Ut, x1, xt, 0, 0, false, false, false, P)
  for (let i = 0; i < 2; i++) {
    let a = 0
    for (let m = 0; m < 4; m++) {
      if (m === 2)
        continue
      const q = B2[4 * i + m]
      a += q * dt[m]
      A1[4 * i + m] += v * q
      A2[5 * i + m] = w * q
    }
    A2[5 * i + 2] = 0
    A2[5 * i + 4] = Rx[2 * i + 1] + a
    Rx[2 * i] -= v * a
    Rx[2 * i + 1] = -w * a
  }
  R[2] = 0
  for (let j = 0; j < 4; j++) A1[8 + j] = 0
  for (let j = 0; j < 5; j++) A2[10 + j] = 0
  Rx[4] = 0
  Rx[5] = 0
  // turbulent part
  for (let k = 0; k < 4; k++) Utt[k] = Ut[k]
  blvar(Vt, Ut[0], Ut[1], 0.03, Ut[3], true, false, P)
  ctau_init(Vt, P, c4)
  const ct = c4[0]
  const c = c4[1]
  const f = c4[2]
  Utt[2] = ct
  blvar(Vt, Ut[0], Ut[1], ct, Ut[3], true, false, P)
  for (let m = 0; m < 4; m++) gt[m] = c * Vt[CTEQ + m + 1] + f * Vt[HK + m + 1]
  bldif(Rt, B1, B2, Bx, Vt, V2, Utt, U2, xt, x2, 0, 0, true, false, false, P)
  for (let i = 0; i < 3; i++) {
    R[i] += Rt[i]
    let a = 0
    for (let m = 0; m < 4; m++) {
      A2[5 * i + m] += B2[4 * i + m]
      if (m === 2)
        continue
      const q = B1[4 * i + m] + B1[4 * i + 2] * gt[m]
      a += q * dt[m]
      A1[4 * i + m] += v * q
      A2[5 * i + m] += w * q
    }
    A2[5 * i + 4] += Bx[2 * i] + a
    Rx[2 * i] -= v * a
    Rx[2 * i + 1] += Bx[2 * i + 1] - w * a
  }
}

// ============ SMALL LINEAR ALGEBRA ==============

// Solves A x = b in place (row equilibration, partial pivoting); A has row length ld. False if singular
export function gauss(A: Float64Array, b: Float64Array, n: number, ld: number): boolean {
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let j = 0; j < n; j++) s = pmax(s, Math.abs(A[i * ld + j]))
    if (!(s > 0))
      return false
    s = 1 / s
    for (let j = 0; j < n; j++) A[i * ld + j] *= s
    b[i] *= s
  }
  for (let k = 0; k < n; k++) {
    let p = k
    for (let i = k + 1; i < n; i++) {
      if (Math.abs(A[i * ld + k]) > Math.abs(A[p * ld + k]))
        p = i
    }
    if (!(Math.abs(A[p * ld + k]) > 1e-300))
      return false
    if (p !== k) {
      for (let j = 0; j < n; j++) {
        const t = A[p * ld + j]
        A[p * ld + j] = A[k * ld + j]
        A[k * ld + j] = t
      }
      const t = b[p]
      b[p] = b[k]
      b[k] = t
    }
    for (let i = k + 1; i < n; i++) {
      const f = A[i * ld + k] / A[k * ld + k]
      for (let j = k; j < n; j++) A[i * ld + j] -= f * A[k * ld + j]
      b[i] -= f * b[k]
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) b[i] -= A[i * ld + j] * b[j]
    b[i] /= A[i * ld + i]
  }
  return true
}

export const TLD = 14 // row length of T in free_elim

// Gauss-Jordan with complete pivoting on the m equations, n unknowns system [A | I_m] stored in T.
// On return row r gives unknown piv[r]: x[piv[r]] = sum_k T[r, n+k] rhs[k] - sum_free T[r, j] x[j].
// The unknowns left free (used = 0) are the ones that keep the pivots largest, so the elimination does
// not break down at separation, where ue cannot be prescribed. False if singular.
export function free_elim(T: Float64Array, m: number, n: number, scale: Float64Array, piv: Int32Array, used: Uint8Array): boolean {
  for (let i = 0; i < m; i++) {
    let s = 0
    for (let j = 0; j < n; j++) s = pmax(s, Math.abs(T[i * TLD + j]) * scale[j])
    s = s > 0 ? 1 / s : 1
    for (let j = 0; j < n; j++) T[i * TLD + j] *= s
    for (let j = 0; j < m; j++) T[i * TLD + n + j] = j === i ? s : 0
  }
  for (let j = 0; j < n; j++) used[j] = 0
  for (let r = 0; r < m; r++) {
    let best = -1
    let pi = -1
    let pj = -1
    for (let i = r; i < m; i++) {
      for (let j = 0; j < n; j++) {
        if (!used[j]) {
          const v = Math.abs(T[i * TLD + j]) * scale[j]
          if (v > best) {
            best = v
            pi = i
            pj = j
          }
        }
      }
    }
    if (!(best > 1e-300))
      return false
    if (pi !== r) {
      for (let j = 0; j < n + m; j++) {
        const t = T[pi * TLD + j]
        T[pi * TLD + j] = T[r * TLD + j]
        T[r * TLD + j] = t
      }
    }
    used[pj] = 1
    piv[r] = pj
    const f = 1 / T[r * TLD + pj]
    for (let j = 0; j < n + m; j++) T[r * TLD + j] *= f
    for (let i = 0; i < m; i++) {
      const g = T[i * TLD + pj]
      if (i !== r && g !== 0)
        for (let j = 0; j < n + m; j++) T[i * TLD + j] -= g * T[r * TLD + j]
    }
  }
  return true
}
