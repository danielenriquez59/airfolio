// Boundary-layer closures of nfoil.py (references/nfoil/nfoil.py, MIT licence; full notice in geometry.ts).
// Same names as the Python kernels. Only P[BLM] = 0 (the default closures) is ported, and the wake
// shear-stress factor xctwake is left out (always 1).
//
// Kernels do not allocate: a function that returns several numbers in Python writes them, in the same
// order, to its last argument `o`.

// parameter vector indices
export const VINF = 0
export const MU0 = 1
export const RHO0 = 2
export const H0 = 3
export const TSRAT = 4
export const GAM = 5
export const KTL = 6
export const MINF = 7
export const SLAGK = 8
export const DLR = 9
export const CUQ = 10
export const NCRIT = 11
export const CTAUC = 12
export const CTAUE = 13
export const GA = 14
export const GB = 15
export const GC = 16
export const KLM = 17

// Secondary variables V: 12 rows of [value, d/dth, d/dds, d/dsa, d/due]; the constants are row offsets
export const HK = 0
export const RET = 5
export const HS = 10
export const CF = 15
export const CDI = 20
export const US = 25
export const CTEQ = 30
export const DE = 35
export const M2 = 40
export const HSS = 45
export const H = 50
export const UK = 55
export const newV = () => new Float64Array(60)

const LN10 = 2.302585092994046
export const HKW = 1.00005 // lower limit of Hk in the wake

// Python's max/min: unlike Math.max, max(a, NaN) is a. The solver's failure paths depend on it.
export const pmax = (a: number, b: number) => (b > a ? b : a)
export const pmin = (a: number, b: number) => (b < a ? b : a)

// [cf, d/dHk, d/dRet]
export function cf_lam(Hk: number, Ret: number, o: Float64Array): void {
  let n: number
  let n_Hk: number
  if (Hk < 5.5) {
    const a = 5.5 - Hk
    const t = a * a * a / (Hk + 1)
    n = 0.0727 * t - 0.07
    n_Hk = -0.0727 * (3 * a * a / (Hk + 1) + t / (Hk + 1))
  }
  else {
    const a = Hk - 4.5
    const t = 1 - 1 / a
    n = 0.015 * t * t - 0.07
    n_Hk = 0.03 * t / (a * a)
  }
  const cf = n / Ret
  o[0] = cf
  o[1] = n_Hk / Ret
  o[2] = -cf / Ret
}

// Coles skin friction: [cf, d/dHk, d/dRet, d/dM2]
export function cf_turb(Hk: number, Ret: number, Ms: number, gam: number, o: Float64Array): void {
  const g = 0.5 * (gam - 1)
  const Fc = Math.sqrt(1 + g * Ms)
  const Fc_M = 0.5 * g / Fc
  let aa = -1.33 * Hk
  let aa_Hk = -1.33
  if (aa < -17) {
    const e = 3 * Math.exp((aa + 17) / 3)
    aa = -20 + e
    aa_Hk *= e / 3
  }
  let bb = Math.log(Ret / Fc)
  let bb_R = 1 / Ret
  let bb_M = -Fc_M / Fc
  if (bb < 3) {
    bb = 3
    bb_R = 0
    bb_M = 0
  }
  const bl = bb / LN10
  const cc = -1.74 - 0.31 * Hk
  const th = Math.tanh(4 - Hk / 0.875)
  const lbl = Math.log(bl)
  const c0 = 0.3 * Math.exp(aa + cc * lbl)
  const cf = (c0 + 1.1e-4 * (th - 1)) / Fc
  const t = c0 * cc / bb / Fc
  o[0] = cf
  o[1] = (c0 * (aa_Hk - 0.31 * lbl) - 1.1e-4 * (1 - th * th) / 0.875) / Fc
  o[2] = t * bb_R
  o[3] = t * bb_M - cf / Fc * Fc_M
}

// [Hs, d/dHk]
export function Hs_lam(Hk: number, o: Float64Array): void {
  const a = Hk - 4.35
  if (Hk < 4.35) {
    const n = 0.0111 * a * a - 0.0278 * a * a * a
    const h = Hk + 1
    o[0] = n / h + 1.528 - 0.0002 * (a * Hk) * (a * Hk)
    o[1] = (0.0222 * a - 0.0834 * a * a) / h - n / (h * h) - 0.0004 * a * Hk * (Hk + a)
  }
  else {
    o[0] = 0.015 * a * a / Hk + 1.528
    o[1] = 0.03 * a / Hk - 0.015 * a * a / (Hk * Hk)
  }
}

// [Hs, d/dHk, d/dRet, d/dM2]
export function Hs_turb(Hk: number, Ret: number, Ms: number, o: Float64Array): void {
  const Hsmin = 1.5
  const dHsinf = 0.015
  let Ho = 4
  let Ho_R = 0
  if (Ret > 400) {
    Ho = 3 + 400 / Ret
    Ho_R = -400 / (Ret * Ret)
  }
  let Rb = 200
  let Rb_R = 0
  if (Ret > 200) {
    Rb = Ret
    Rb_R = 1
  }
  let Hs: number
  let Hs_Hk: number
  let Hs_R: number
  if (Hk < Ho) {
    const Hr = (Ho - Hk) / (Ho - 1)
    const Hr_Hk = -1 / (Ho - 1)
    const Hr_R = (1 - Hr) / (Ho - 1) * Ho_R
    const c = 2 - Hsmin - 4 / Rb
    const f = 1.5 / (Hk + 0.5)
    Hs = c * Hr * Hr * f + Hsmin + 4 / Rb
    Hs_Hk = -c * Hr * Hr * f / (Hk + 0.5) + 2 * c * Hr * f * Hr_Hk
    Hs_R = 2 * c * Hr * f * Hr_R + (Hr * Hr * f - 1) * 4 / (Rb * Rb) * Rb_R
  }
  else {
    const lr = Math.log(Rb)
    const lr_R = Rb_R / Rb
    const d = Hk - Ho
    const a = d + 4 / lr
    const a_R = -Ho_R - 4 / (lr * lr) * lr_R
    const b = 0.007 * lr / (a * a) + dHsinf / Hk
    const b_Hk = -0.014 * lr / (a * a * a) - dHsinf / (Hk * Hk)
    const b_R = 0.007 * lr_R / (a * a) - 0.014 * lr / (a * a * a) * a_R
    Hs = Hsmin + 4 / Rb + d * d * b
    Hs_Hk = 2 * d * b + d * d * b_Hk
    Hs_R = -4 / (Rb * Rb) * Rb_R - 2 * d * b * Ho_R + d * d * b_R
  }
  const den = 1 + 0.014 * Ms
  Hs = (Hs + 0.028 * Ms) / den
  o[0] = Hs
  o[1] = Hs_Hk / den
  o[2] = Hs_R / den
  o[3] = (0.028 - 0.014 * Hs) / den
}

// [cDi, d/dHk, d/dRet]
export function cDi_lam(Hk: number, Ret: number, o: Float64Array): void {
  let n: number
  let n_Hk: number
  if (Hk < 4) {
    const a = 4 - Hk
    const t = a * a * a * a * Math.sqrt(a)
    n = 0.00205 * t * a + 0.207
    n_Hk = -0.00205 * 5.5 * t
  }
  else {
    const a = Hk - 4
    const d = 1 + 0.02 * a * a
    n = -0.0016 * a * a / d + 0.207
    n_Hk = -0.0032 * a / (d * d)
  }
  const c = n / Ret
  o[0] = c
  o[1] = n_Hk / Ret
  o[2] = -c / Ret
}

// Sets the UK, M2, H, HK, RET rows of V. ds excludes the wake gap
export function kinematics(V: Float64Array, th: number, ds: number, ue: number, P: Float64Array): void {
  const Vinf = P[VINF]
  const h = ds / th
  V[H] = h
  V[H + 1] = -h / th
  V[H + 2] = 1 / th
  V[H + 3] = 0
  V[H + 4] = 0
  let uk = ue
  let uk_u = 1
  let Ms = 0
  let Ms_u = 0
  let Hk = h
  let Hk_H = 1
  let Ret: number
  if (P[MINF] > 0) {
    const l = P[KTL]
    const g1 = P[GAM] - 1
    const den = 1 - l * (ue / Vinf) * (ue / Vinf)
    const den_u = -2 * l * ue / (Vinf * Vinf)
    uk = ue * (1 - l) / den
    uk_u = (1 - l) / den - uk / den * den_u
    const c2 = g1 * (P[H0] - 0.5 * uk * uk)
    Ms = uk * uk / c2
    Ms_u = (2 * uk / c2 + Ms / c2 * g1 * uk) * uk_u
    const dk = 1 + 0.113 * Ms
    Hk = (h - 0.29 * Ms) / dk
    Hk_H = 1 / dk
    V[HK + 4] = (-0.29 - 0.113 * Hk) / dk * Ms_u
    const Tr = 1 - 0.5 * uk * uk / P[H0]
    const Tr_u = -uk / P[H0] * uk_u
    const Ts = P[TSRAT]
    const f = Tr ** 1.5 * (1 + Ts) / (Tr + Ts)
    const f_u = (1.5 * f / Tr - f / (Tr + Ts)) * Tr_u
    const dr = 1 + 0.5 * g1 * Ms
    const rho = P[RHO0] / dr ** (1 / g1)
    const rho_u = -rho / dr * 0.5 * Ms_u
    const mu = P[MU0] * f
    Ret = rho * uk * th / mu
    V[RET + 1] = rho * uk / mu
    V[RET + 4] = Ret * (rho_u / rho + uk_u / uk - f_u / f)
  }
  else {
    V[HK + 4] = 0
    Ret = P[RHO0] * th * ue / P[MU0]
    V[RET + 1] = P[RHO0] * ue / P[MU0]
    V[RET + 4] = P[RHO0] * th / P[MU0]
  }
  V[UK] = uk
  V[UK + 1] = 0
  V[UK + 2] = 0
  V[UK + 3] = 0
  V[UK + 4] = uk_u
  V[M2] = Ms
  V[M2 + 1] = 0
  V[M2 + 2] = 0
  V[M2 + 3] = 0
  V[M2 + 4] = Ms_u
  V[HK] = Hk
  V[HK + 1] = -Hk_H * h / th
  V[HK + 2] = Hk_H / th
  V[HK + 3] = 0
  V[RET] = Ret
  V[RET + 2] = 0
  V[RET + 3] = 0
}

const c4 = new Float64Array(4)

// All secondary variables and their derivatives at a node
export function blvar(V: Float64Array, th: number, ds: number, sa: number, ue: number, turb: boolean, wake: boolean, P: Float64Array): void {
  kinematics(V, th, ds, ue, P)
  const Hkmin = wake ? HKW : 1.05
  if (V[HK] < Hkmin)
    V[HK] = Hkmin
  const Hk = V[HK]
  const Ret = V[RET]
  const Ms = V[M2]
  const h = V[H]

  if (turb) {
    Hs_turb(Hk, Ret, Ms, c4)
  }
  else {
    Hs_lam(Hk, c4)
    c4[2] = 0
    c4[3] = 0
  }
  const Hs = c4[0]
  const Hs_Hk = c4[1]
  const Hs_R = c4[2]
  const Hs_M = c4[3]
  V[HS] = Hs
  const n = 0.064 / (Hk - 0.8) + 0.251
  V[HSS] = Ms * n
  const Hss_Hk = -0.064 * Ms / ((Hk - 0.8) * (Hk - 0.8))
  for (let k = 1; k < 5; k++) {
    V[HS + k] = Hs_Hk * V[HK + k] + Hs_R * V[RET + k] + Hs_M * V[M2 + k]
    V[HSS + k] = Hss_Hk * V[HK + k] + n * V[M2 + k]
  }

  if (!turb) {
    cf_lam(Hk, Ret, c4)
    V[CF] = c4[0]
    for (let k = 1; k < 5; k++) V[CF + k] = c4[1] * V[HK + k] + c4[2] * V[RET + k]
    cDi_lam(Hk, Ret, c4)
    V[CDI] = c4[0]
    for (let k = 1; k < 5; k++) V[CDI + k] = c4[1] * V[HK + k] + c4[2] * V[RET + k]
    return
  }

  // slip velocity
  const bi = 1 / P[GB]
  const t = 1 - bi * (Hk - 1) / h
  let Us = 0.5 * Hs * t
  if (!wake && Us > 0.95) {
    Us = 0.98
    for (let k = 1; k < 5; k++) V[US + k] = 0
  }
  else {
    const a = 0.5 * t
    const b = -0.5 * Hs * bi / h
    const c = 0.5 * Hs * bi * (Hk - 1) / (h * h)
    for (let k = 1; k < 5; k++) V[US + k] = a * V[HS + k] + b * V[HK + k] + c * V[H + k]
  }
  V[US] = Us

  // equilibrium shear stress
  let Hkc = Hk - 1
  let Hkc_Hk = 1
  let Hkc_R = 0
  if (!wake) {
    Hkc = Hk - 1 - P[GC] / Ret
    Hkc_R = P[GC] / (Ret * Ret)
    if (Hkc < 0.01) {
      Hkc = 0.01
      Hkc_Hk = 0
      Hkc_R = 0
    }
  }
  const CC = 0.5 / (P[GA] * P[GA] * P[GB])
  const ce = Math.sqrt(CC * Hs * (Hk - 1) * Hkc * Hkc / ((1 - Us) * h * Hk * Hk))
  V[CTEQ] = ce
  {
    const q = 0.5 * ce
    const a = q / Hs
    const b = q / (1 - Us)
    const c = -q / h
    const d = q * (1 / (Hk - 1) + 2 * Hkc_Hk / Hkc - 2 / Hk)
    const e = q * 2 * Hkc_R / Hkc
    for (let k = 1; k < 5; k++)
      V[CTEQ + k] = a * V[HS + k] + b * V[US + k] + c * V[H + k] + d * V[HK + k] + e * V[RET + k]
  }

  // skin friction and wall dissipation
  if (wake) {
    for (let k = 0; k < 5; k++) {
      V[CF + k] = 0
      V[CDI + k] = 0
    }
  }
  else {
    cf_turb(Hk, Ret, Ms, P[GAM], c4)
    const cf = c4[0]
    const lr = Math.log(Ret)
    const Hm = 2.1 / lr
    const Hm_R = -2.1 / (lr * lr) / Ret
    const z = Math.tanh((Hk - 1) / Hm)
    const fac = 0.5 + 0.5 * z
    const dz = 0.5 * (1 - z * z)
    const fac_Hk = dz / Hm
    const fac_R = -dz * (Hk - 1) / (Hm * Hm) * Hm_R
    const cd = cf * Us / Hs * fac
    const a = Us / Hs * fac
    const b = cf / Hs * fac
    const c = -cd / Hs
    const d = cf * Us / Hs
    V[CDI] = cd
    V[CF] = cf
    for (let k = 1; k < 5; k++) {
      V[CF + k] = c4[1] * V[HK + k] + c4[2] * V[RET + k] + c4[3] * V[M2 + k]
      V[CDI + k] = a * V[CF + k] + b * V[US + k] + c * V[HS + k] + d * (fac_Hk * V[HK + k] + fac_R * V[RET + k])
    }
  }

  // outer-layer and laminar-stress dissipation
  const w = 0.995 - Us
  const d1 = sa * sa * w * 2 / Hs
  const d2 = 0.3 * w * w / (Hs * Ret)
  V[CDI] += d1 + d2
  {
    const a = -2 * sa * sa / Hs - 0.6 * w / (Hs * Ret)
    const b = -(d1 + d2) / Hs
    const c = -d2 / Ret
    for (let k = 1; k < 5; k++) V[CDI + k] += a * V[US + k] + b * V[HS + k] + c * V[RET + k]
  }
  V[CDI + 3] += 4 * sa * w / Hs
  if (wake) {
    Hs_lam(Hk, c4)
    const Hl = c4[0]
    const r = 1 - 1 / Hk
    const nu = 2.2 * r * r / Hk
    const nu_Hk = 2.2 * (2 * r / (Hk * Hk * Hk) - r * r / (Hk * Hk))
    const cl = nu / (Hl * Ret)
    c4[1] = nu_Hk / (Hl * Ret) - cl / Hl * c4[1]
    c4[0] = cl
    c4[2] = -cl / Ret
  }
  else {
    cDi_lam(Hk, Ret, c4)
  }
  if (c4[0] > V[CDI]) {
    V[CDI] = c4[0]
    for (let k = 1; k < 5; k++) V[CDI + k] = c4[1] * V[HK + k] + c4[2] * V[RET + k]
  }
  if (wake)
    for (let k = 0; k < 5; k++) V[CDI + k] *= 2

  // thickness measure
  const aa = 3.15 + 1.72 / (Hk - 1)
  const de = th * aa + ds
  if (de > 12 * th) {
    V[DE] = 12 * th
    V[DE + 1] = 12
    V[DE + 2] = 0
    V[DE + 3] = 0
    V[DE + 4] = 0
  }
  else {
    V[DE] = de
    const b = -1.72 * th / ((Hk - 1) * (Hk - 1))
    for (let k = 1; k < 5; k++) V[DE + k] = b * V[HK + k]
    V[DE + 1] += aa
    V[DE + 2] += 1
  }
}

// Envelope amplification rate: [value, d/dHk, d/dRet, d/dth]
export function damp_env(Hk: number, Ret: number, th: number, o: Float64Array): void {
  const h = 1 / (Hk - 1)
  const h_Hk = -h * h
  const aa = 2.492 * h ** 0.43
  const bb = Math.tanh(14 * h - 9.24)
  const lrc = aa + 0.7 * (bb + 1)
  const lrc_h = 0.43 * aa / h + 0.7 * 14 * (1 - bb * bb)
  const dl = 0.1
  const lr = Math.log(Ret) / LN10
  if (lr < lrc - dl) {
    o[0] = 0
    o[1] = 0
    o[2] = 0
    o[3] = 0
    return
  }
  const rn = (lr - (lrc - dl)) / (2 * dl)
  let rf = 1
  let rf_h = 0
  let rf_R = 0
  if (!(rn >= 1)) {
    rf = rn * rn * (3 - 2 * rn)
    const d = 6 * rn * (1 - rn) / (2 * dl)
    rf_h = -d * lrc_h
    rf_R = d / (LN10 * Ret)
  }
  const ar = 3.87 * h - 2.52
  const ex = Math.exp(-ar * ar)
  const da = 0.028 * (Hk - 1) - 0.0345 * ex
  const da_Hk = 0.028 + 0.0345 * ex * 2 * ar * 3.87 * h_Hk
  const e = 0.1 * Math.exp(-20 * h)
  const af = -0.05 + 2.7 * h - 5.5 * h * h + 3 * h * h * h + e
  const af_h = 2.7 - 11 * h + 9 * h * h - 20 * e
  const v = rf * af * da / th
  o[0] = v
  o[1] = ((rf_h * af + rf * af_h) * h_Hk * da + rf * af * da_Hk) / th
  o[2] = rf_R * af * da / th
  o[3] = -v / th
}

const da1 = new Float64Array(4)
const da2 = new Float64Array(4)

// Average amplification rate over an interval: [value, d/d(Hk1, R1, t1, n1), d/d(Hk2, R2, t2, n2)]
export function amp_rate(Hk1: number, R1: number, t1: number, n1: number, Hk2: number, R2: number, t2: number, n2: number, P: Float64Array, o: Float64Array): void {
  const nc = P[NCRIT]
  damp_env(Hk1 > 1.05 ? Hk1 : 1.05, R1, t1, da1)
  damp_env(Hk2 > 1.05 ? Hk2 : 1.05, R2, t2, da2)
  const x1 = Math.tanh(5 * (n1 - nc))
  const x2 = Math.tanh(5 * (n2 - nc))
  const e1 = 0.001 * (1 + x1) / t1
  const e2 = 0.001 * (1 + x2) / t2
  o[0] = 0.5 * (da1[0] + da2[0] + e1 + e2)
  o[1] = 0.5 * da1[1]
  o[2] = 0.5 * da1[2]
  o[3] = 0.5 * (da1[3] - e1 / t1)
  o[4] = 0.0025 * (1 - x1 * x1) / t1
  o[5] = 0.5 * da2[1]
  o[6] = 0.5 * da2[2]
  o[7] = 0.5 * (da2[3] - e2 / t2)
  o[8] = 0.0025 * (1 - x2 * x2) / t2
}

// Shear lag constant [K, dK/dHk]: constant, or (P[KLM] = 2) RFOIL's, TNO 2025 R12861
export function shear_lag(Hk: number, P: Float64Array, o: Float64Array): void {
  if (P[KLM] === 2) {
    const t = Math.tanh(0.8 * Hk - 4.48)
    o[0] = 4.625 - 0.975 * t
    o[1] = -0.975 * 0.8 * (1 - t * t)
  }
  else {
    o[0] = P[SLAGK]
    o[1] = 0
  }
}
