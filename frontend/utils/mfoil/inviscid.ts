// Panel method, wake, stagnation point and force integration of nfoil.py
// (references/nfoil/nfoil.py, MIT licence; full notice in geometry.ts). Conventions in types.ts.

import type { Mfoil, Param } from './types.ts'
import { CF, CTAUC, CTAUE, CUQ, DLR, GA, GAM, GB, GC, H0, HK, KLM, KTL, M2, MINF, MU0, NCRIT, RHO0, SLAGK, TSRAT, UK, VINF, blvar, kinematics, newV } from './closures.ts'
import { luFactor, luSolve } from './linalg.ts'
import { TE_info, cosd, sind, space_geom } from './geometry.ts'

// ============ PANEL KERNELS ==============
// Results go to `o` (velocities per unit strength at each panel end), so that nothing is allocated.

const C0 = 0.5 / Math.PI
const p = new Float64Array(9) // [tx, tz, x, z, d, l1, l2, t1, t2] of the last _panel call; d = 0 if degenerate
const o = new Float64Array(4)

function _panel(x1: number, z1: number, x2: number, z2: number, xi: number, zi: number): boolean {
  let tx = x2 - x1
  let tz = z2 - z1
  const d = Math.sqrt(tx * tx + tz * tz)
  if (d < 1e-15)
    return false
  tx /= d
  tz /= d
  const a = xi - x1
  const b = zi - z1
  const x = a * tx + b * tz
  const z = -a * tz + b * tx
  const r1 = Math.sqrt(x * x + z * z)
  const r2 = Math.sqrt((x - d) * (x - d) + z * z)
  let t1 = Math.atan2(z, x)
  let t2 = Math.atan2(z, x - d)
  let l1 = 0
  let l2 = 0
  if (r1 < 1e-9)
    t1 = t2 = Math.PI
  else
    l1 = Math.log(r1)
  if (r2 < 1e-9)
    t1 = t2 = 0
  else
    l2 = Math.log(r2)
  p[0] = tx
  p[1] = tz
  p[2] = x
  p[3] = z
  p[4] = d
  p[5] = l1
  p[6] = l2
  p[7] = t1
  p[8] = t2
  return true
}

// panel-axes velocities (u1, w1), (u2, w2) of the two ends -> o
function rotate(u1: number, w1: number, u2: number, w2: number): void {
  const tx = p[0]
  const tz = p[1]
  o[0] = u1 * tx - w1 * tz
  o[1] = u1 * tz + w1 * tx
  o[2] = u2 * tx - w2 * tz
  o[3] = u2 * tz + w2 * tx
}

function vortex_velocity(x1: number, z1: number, x2: number, z2: number, xi: number, zi: number): void {
  if (!_panel(x1, z1, x2, z2, xi, zi)) {
    o.fill(0)
    return
  }
  const x = p[2]
  const z = p[3]
  const d = p[4]
  const dl = p[5] - p[6]
  const dt = p[8] - p[7]
  const u2 = -(2 * z * dl - 2 * x * dt) / (4 * Math.PI * d)
  const w2 = -(x * dl - d + z * dt) / (2 * Math.PI * d)
  rotate(dt / (2 * Math.PI) - u2, -dl / (2 * Math.PI) - w2, u2, w2)
}

// constant-source panel: only o[0], o[1]
function source_velocity(x1: number, z1: number, x2: number, z2: number, xi: number, zi: number): void {
  if (!_panel(x1, z1, x2, z2, xi, zi)) {
    o.fill(0)
    return
  }
  rotate((p[5] - p[6]) / (2 * Math.PI), (p[8] - p[7]) / (2 * Math.PI), 0, 0)
}

function linsource_velocity(x1: number, z1: number, x2: number, z2: number, xi: number, zi: number): void {
  if (!_panel(x1, z1, x2, z2, xi, zi)) {
    o.fill(0)
    return
  }
  const x = p[2]
  const z = p[3]
  const d = p[4]
  const dl = p[5] - p[6]
  const dt = p[8] - p[7]
  const u2 = (x * dl - d + z * dt) / (2 * Math.PI * d)
  const w2 = (-z * dl + x * dt) / (2 * Math.PI * d)
  rotate(dl / (2 * Math.PI) - u2, dt / (2 * Math.PI) - w2, u2, w2)
}

// Streamfunction influence at the airfoil nodes of linear vortices on the airfoil, the TE panel and the
// surface psi (A [N+1, N+1]), and of constant sources on the airfoil panels (B [N+1, N-1])
export function airfoil_influence(X: Float64Array, tcp: number, tdp: number): [Float64Array, Float64Array] {
  const N = X.length / 2
  const A = new Float64Array((N + 1) * (N + 1))
  const B = new Float64Array((N + 1) * (N - 1))
  for (let i = 0; i < N; i++) {
    const Ai = i * (N + 1)
    for (let j = 0; j < N; j++) {
      const k = j < N - 1 ? j + 1 : 0
      if (!_panel(X[j], X[N + j], X[k], X[N + k], X[i], X[N + i]))
        continue
      const x = p[2]
      const z = p[3]
      const d = p[4]
      const l1 = p[5]
      const l2 = p[6]
      const t1 = p[7]
      const t2 = p[8]
      const r1 = x * x + z * z
      const r2 = (x - d) * (x - d) + z * z
      const p1 = C0 * (z * (t2 - t1) - d + x * l1 - (x - d) * l2)
      const p2 = (x * p1 + C0 * (0.5 * r2 * l2 - 0.5 * r1 * l1 - 0.25 * r2 + 0.25 * r1)) / d
      let ps = C0 * (x * (t1 - t2) + d * t2 + z * l1 - z * l2)
      ps = t1 + t2 > Math.PI ? ps - 0.25 * d : ps + 0.75 * d
      if (j < N - 1) {
        A[Ai + j] += p1 - p2
        A[Ai + j + 1] += p2
        B[i * (N - 1) + j] = ps
      }
      else { // trailing-edge panel: constant source and vortex
        const q = 0.5 * tcp * ps - 0.5 * tdp * p1
        A[Ai] -= q
        A[Ai + N - 1] += q
      }
    }
    A[Ai + N] = -1
  }
  return [A, B]
}

// linear-source panel: streamfunction per unit strength at each end -> o[0], o[1]
function linsource_stream(x1: number, z1: number, x2: number, z2: number, xi: number, zi: number): void {
  if (!_panel(x1, z1, x2, z2, xi, zi)) {
    o.fill(0)
    return
  }
  const x = p[2]
  const z = p[3]
  const d = p[4]
  const t1 = p[7] < 0 ? p[7] + 2 * Math.PI : p[7]
  const t2 = p[8] < 0 ? p[8] + 2 * Math.PI : p[8]
  const r1 = x * x + z * z
  const r2 = (x - d) * (x - d) + z * z
  const p1 = C0 * (x * (t1 - t2) + t2 * d + z * (p[5] - p[6]))
  const p2 = (x * p1 + C0 * (0.5 * r2 * t2 - 0.5 * r1 * t1 - 0.5 * z * d)) / d
  o[0] = p1 - p2
  o[1] = p2
}

// Two-piece linear wake sources: calls piece(start, end) for each half panel around the wake nodes, which puts its
// influence per unit strength at each end in o[0], o[1], and adds them to the row of B that starts at r0
function wake_pieces(Xw: Float64Array, B: Float64Array, r0: number, piece: (xa: number, za: number, xb: number, zb: number) => void): void {
  const Nw = Xw.length / 2
  for (let j = 0; j < Nw - 1; j++) {
    const xa = Xw[j]
    const za = Xw[Nw + j]
    let xb = Xw[j + 1]
    let zb = Xw[Nw + j + 1]
    const xm = 0.5 * (xa + xb)
    const zm = 0.5 * (za + zb)
    if (j === Nw - 2) { // ghost extension
      xb = 2 * xb - xm
      zb = 2 * zb - zm
    }
    piece(xa, za, xm, zm)
    if (j > 0) {
      B[r0 + j] += 0.5 * o[0] + o[1]
      B[r0 + j - 1] += 0.5 * o[0]
    }
    else { // up to the trailing edge, the strength of the first interval
      B[r0 + j] += o[0] + o[1]
    }
    piece(xm, zm, xb, zb)
    B[r0 + j] += o[0] + 0.5 * o[1]
    B[r0 + (j < Nw - 2 ? j + 1 : j)] += 0.5 * o[1]
  }
}

// Streamfunction at the airfoil nodes due to the wake sources [N+1, Nw-1]
export function wake_source_stream(X: Float64Array, Xw: Float64Array): Float64Array {
  const N = X.length / 2
  const m = Xw.length / 2 - 1
  const B = new Float64Array((N + 1) * m)
  for (let i = 0; i < N; i++)
    wake_pieces(Xw, B, i * m, (xa, za, xb, zb) => linsource_stream(xa, za, xb, zb, X[i], X[N + i]))
  return B
}

// Velocity at (x, z) per unit airfoil vortex strength -> Vg [2, N]
export function gamma_velocity(X: Float64Array, tcp: number, tdp: number, x: number, z: number, Vg: Float64Array): void {
  const N = X.length / 2
  Vg.fill(0)
  for (let j = 0; j < N - 1; j++) {
    vortex_velocity(X[j], X[N + j], X[j + 1], X[N + j + 1], x, z)
    Vg[j] += o[0]
    Vg[N + j] += o[1]
    Vg[j + 1] += o[2]
    Vg[N + j + 1] += o[3]
  }
  source_velocity(X[N - 1], X[2 * N - 1], X[0], X[N], x, z)
  const u = o[0]
  const w = o[1]
  vortex_velocity(X[N - 1], X[2 * N - 1], X[0], X[N], x, z)
  const f = -0.5 * tcp * u + 0.5 * tdp * (o[0] + o[2])
  const g = -0.5 * tcp * w + 0.5 * tdp * (o[1] + o[3])
  Vg[0] += f
  Vg[N] += g
  Vg[N - 1] -= f
  Vg[2 * N - 1] -= g
}

// Wake trajectory by a predictor-corrector march along the inviscid streamline. Returns the points
// [2, Nw], unit tangents [2, Nw], and d(wake ue)/d(gamma) [Nw, N]
export function trace_wake(X: Float64Array, gam: Float64Array, tcp: number, tdp: number, Vx: number, Vz: number, x0: number, z0: number, sv: Float64Array): [Float64Array, Float64Array, Float64Array] {
  const N = X.length / 2
  const Nw = sv.length
  const Xw = new Float64Array(2 * Nw)
  const T = new Float64Array(2 * Nw)
  const C = new Float64Array(Nw * N)
  const Vg = new Float64Array(2 * N)
  Xw[0] = x0
  Xw[Nw] = z0
  for (let i = 0; i < Nw - 1; i++) {
    const ds = sv[i + 1] - sv[i]
    for (let q = 0; q < 2; q++) {
      const j = i + q
      gamma_velocity(X, tcp, tdp, Xw[j], Xw[Nw + j], Vg)
      let u = Vx
      let w = Vz
      for (let k = 0; k < N; k++) {
        u += Vg[k] * gam[k]
        w += Vg[N + k] * gam[k]
      }
      const v = Math.sqrt(u * u + w * w)
      T[j] = u / v
      T[Nw + j] = w / v
      for (let k = 0; k < 2 * Nw; k += Nw)
        Xw[k + i + 1] = Xw[k + i] + ds * (q === 0 ? T[k + i] : 0.5 * (T[k + i] + T[k + i + 1]))
    }
  }
  for (let i = 0; i < Nw; i++) {
    gamma_velocity(X, tcp, tdp, Xw[i], Xw[Nw + i], Vg)
    for (let k = 0; k < N; k++) C[i * N + k] = Vg[k] * T[i] + Vg[N + k] * T[Nw + i]
  }
  return [Xw, T, C]
}

// Adds to C (row length m) the tangential velocity at the wake nodes due to all sources [Nw, N+Nw-2]
export function wake_source_velocity(X: Float64Array, Xw: Float64Array, T: Float64Array, C: Float64Array, r0: number, m: number): void {
  const N = X.length / 2
  const Nw = Xw.length / 2
  for (let i = 0; i < Nw; i++) {
    const r = r0 + i * m
    const xi = Xw[i]
    const zi = Xw[Nw + i]
    const tx = T[i]
    const tz = T[Nw + i]
    const e = i === 0 ? 1 : 0
    for (let j = e; j < N - 1 - e; j++) {
      source_velocity(X[j], X[N + j], X[j + 1], X[N + j + 1], xi, zi)
      C[r + j] += o[0] * tx + o[1] * tz
    }
    for (let j = 0; j < Nw; j++) {
      const jm = Math.max(j - 1, 0)
      const jp = Math.min(j + 1, Nw - 1)
      const xc = Xw[j]
      const zc = Xw[Nw + j]
      const xl = 0.5 * (Xw[jm] + xc)
      const zl = 0.5 * (Xw[Nw + jm] + zc)
      let xr = 0.5 * (Xw[jp] + xc)
      let zr = 0.5 * (Xw[Nw + jp] + zc)
      if (j === Nw - 1) {
        xr = 2 * xc - xl
        zr = 2 * zc - zl
      }
      if (i === j) {
        const d1 = Math.sqrt((xc - xl) ** 2 + (zc - zl) ** 2)
        const d2 = Math.sqrt((xr - xc) ** 2 + (zr - zc) ** 2)
        if (j === 0) {
          const dl = Math.sqrt((X[1] - X[0]) ** 2 + (X[N + 1] - X[N]) ** 2)
          const du = Math.sqrt((X[N - 1] - X[N - 2]) ** 2 + (X[2 * N - 1] - X[2 * N - 2]) ** 2)
          C[r] += C0 * (Math.log(dl / d2) + 1)
          C[r + N - 2] += C0 * (Math.log(du / d2) + 1)
          C[r + N - 1] -= C0
        }
        else if (j < Nw - 1) {
          const a = 0.5 * C0 * Math.log(d1 / d2)
          C[r + N - 2 + j] += a + C0
          C[r + N - 1 + j] += a - C0
        }
      }
      else if (j === 0) {
        linsource_velocity(xc, zc, xr, zr, xi, zi)
        C[r + N - 1] += o[2] * tx + o[3] * tz
        const a = o[0] * tx + o[1] * tz
        C[r] += a
        C[r + N - 2] += a
      }
      else if (j === Nw - 1) {
        source_velocity(xl, zl, xr, zr, xi, zi)
        C[r + N + Nw - 3] += o[0] * tx + o[1] * tz
      }
      else {
        // the source strength at the node is the average of both panels
        linsource_velocity(xl, zl, xc, zc, xi, zi)
        let q = o[2] * tx + o[3] * tz
        C[r + N - 2 + j] += o[0] * tx + o[1] * tz + 0.5 * q
        C[r + N - 1 + j] += 0.5 * q
        linsource_velocity(xc, zc, xr, zr, xi, zi)
        q = o[0] * tx + o[1] * tz
        C[r + N - 2 + j] += 0.5 * q
        C[r + N - 1 + j] += 0.5 * q + o[2] * tx + o[3] * tz
      }
    }
  }
}

// Velocity along (cx, cz) at an interior point due to the airfoil vortices [N] and sources [N-1]; closes
// the system at a sharp trailing edge. bis = [xi, zi, cx, cz]
export function sharp_te_rows(X: Float64Array, bis: Float64Array): [Float64Array, Float64Array] {
  const N = X.length / 2
  const [xi, zi, cx, cz] = bis
  const Vg = new Float64Array(2 * N)
  const a = new Float64Array(N)
  const b = new Float64Array(N - 1)
  gamma_velocity(X, 0, 0, xi, zi, Vg)
  for (let j = 0; j < N; j++) a[j] = Vg[j] * cx + Vg[N + j] * cz
  for (let j = 0; j < N - 1; j++) {
    source_velocity(X[j], X[N + j], X[j + 1], X[N + j + 1], xi, zi)
    b[j] = o[0] * cx + o[1] * cz
  }
  return [a, b]
}

// Same, due to the wake sources [Nw-1]
export function sharp_te_wake_row(Xw: Float64Array, bis: Float64Array): Float64Array {
  const [xi, zi, cx, cz] = bis
  const r = new Float64Array(Xw.length / 2 - 1)
  wake_pieces(Xw, r, 0, (xa, za, xb, zb) => {
    linsource_velocity(xa, za, xb, zb, xi, zi)
    o[0] = o[0] * cx + o[1] * cz
    o[1] = o[2] * cx + o[3] * cz
  })
  return r
}

// ============ POST-PROCESSING ==============

// Pressure coefficient (Karman-Tsien)
export function get_cp(u: number, q: Param): number {
  const cp = 1 - (u / q.Vinf) ** 2
  return q.Minf > 0 ? cp / (q.KTb + 0.5 * q.KTl * (1 + q.KTb) * cp) : cp
}

// Forces and moment by cp integration, drag by Squire-Young, and the distributions at all nodes -> M.post
// (Python's calc_force and get_distributions)
export function calc_force(M: Mfoil): void {
  const { chord, xref } = M.geom
  const N = M.foil.N
  const X = M.foil.x
  const P = M.post
  const prm = M.param
  const sa = sind(M.oper.alpha)
  const ca = cosd(M.oper.alpha)
  const n = M.glob.Nsys
  const U = M.glob.U

  const uei = get_ueinv(M)
  const cp = (M.oper.viscous ? U.subarray(3 * n, 4 * n) : uei).map(u => get_cp(u, prm))
  P.cp = cp
  P.cpi = uei.map(u => get_cp(u, prm))

  let cl = 0
  let cm = 0
  let cdpi = 0
  for (let i0 = 1; i0 <= N; i0++) {
    const i = i0 === N ? 0 : i0
    const ip = i0 === N ? N - 1 : i0 - 1
    const dxv0 = X[i] - X[ip]
    const dxv1 = X[N + i] - X[N + ip]
    const dx1nds = dxv0 * (X[ip] - xref[0]) + dxv1 * (X[N + ip] - xref[1])
    const dx2nds = dxv0 * (X[i] - xref[0]) + dxv1 * (X[N + i] - xref[1])
    const cp1 = cp[ip]
    const cp2 = cp[i]
    const cpbar = 0.5 * (cp1 + cp2)
    cl += (-dxv0 * ca - dxv1 * sa) * cpbar
    cdpi += (dxv1 * ca - dxv0 * sa) * cpbar
    cm += cp1 * dx1nds / 3 + cp1 * dx2nds / 6 + cp2 * dx1nds / 6 + cp2 * dx2nds / 3
  }
  P.cl = cl / chord
  P.cm = cm / (chord * chord)
  P.cdpi = cdpi / chord
  P.cd = P.cdf = P.cdp = 0
  if (!M.oper.viscous)
    return

  // secondary variables at all nodes, with the actual (unlimited) shape parameter
  const pv = param_vector(M)
  const V = newV()
  const Vinf = prm.Vinf
  const g1 = prm.gam - 1
  const tau = new Float64Array(n)
  P.th = U.slice(0, n)
  P.ds = U.slice(n, 2 * n)
  P.ue = new Float64Array(n)
  P.cf = new Float64Array(n)
  P.Hk = new Float64Array(n)
  for (let j = 0; j < n; j++) {
    const ds = U[n + j] - (j >= N ? M.vsol.wgap[j - N] : 0)
    blvar(V, U[j], ds, U[2 * n + j], U[3 * n + j], M.vsol.turb[j] === 1, j >= N, pv)
    P.ue[j] = V[UK]
    P.cf[j] = V[CF] * (V[UK] / Vinf) ** 2 // free-stream-based cf
    tau[j] = 0.5 * prm.rho0 / (1 + 0.5 * g1 * V[M2]) ** (1 / g1) * V[CF] * V[UK] ** 2
    kinematics(V, U[j], ds, U[3 * n + j], pv)
    P.Hk[j] = V[HK]
  }

  // Squire-Young relation for total drag (extrapolates theta from the end of the wake)
  const th = U[n - 1]
  const r = P.ue[n - 1] / Vinf
  const g = drag_factor(prm)
  let thinf = th
  if (g > 0 && r < 1) {
    // momentum thickness referred to Vinf instead of ue (Ramanujam et al. 2016, eqs. 7-10): with
    // H1 = (delta-ds)/th, thinf/th = r*H1 - r^2*(H1-1), and H1 scaled by g
    const H1 = 3.15 + 1.72 / (Math.max(P.Hk[n - 1], 1.001) - 1)
    thinf = th * (1 + (1 - r) * (r * (g * H1 - 1) - 1))
  }
  P.cd = 2 * thinf / chord * r ** ((5 + U[2 * n - 1] / th) / 2)

  // skin friction drag
  let Df = 0
  for (let si = 0; si < 2; si++) {
    let x1 = M.isol.xstag[0] * ca + M.isol.xstag[1] * sa
    let t1 = 0
    for (const j of M.vsol.Is[si]) {
      const x2 = X[j] * ca + X[N + j] * sa
      Df += 0.5 * (t1 + tau[j]) * (x2 - x1)
      x1 = x2
      t1 = tau[j]
    }
  }
  P.cdf = Df / (0.5 * M.oper.rho * Vinf ** 2 * chord)
  P.cdp = P.cd - P.cdf
}

// Factor g of the drag correction. 'auto' scales the value fitted for XFOIL, 0.4, with the equilibrium
// shear stress: J. Aircraft 53(6), 2016, eq. 25
export function drag_factor(q: Param): number {
  return q.dragcorr === 'auto' ? q.GA ** 2 * q.GB / (42.0841 * 2) : q.dragcorr
}

// Packs the parameters used by the boundary-layer kernels
export function param_vector(M: Mfoil): Float64Array {
  const q = M.param
  const v = new Float64Array(18)
  v[VINF] = q.Vinf
  v[MU0] = q.mu0
  v[RHO0] = q.rho0
  v[H0] = q.H0
  v[TSRAT] = q.Tsrat
  v[GAM] = q.gam
  v[KTL] = q.KTl
  v[MINF] = q.Minf
  v[SLAGK] = q.SlagK
  v[DLR] = q.Dlr
  v[CUQ] = q.Cuq
  v[NCRIT] = q.ncrit
  v[CTAUC] = q.CtauC
  v[CTAUE] = q.CtauE
  v[GA] = q.GA
  v[GB] = q.GB
  v[GC] = q.GC
  v[KLM] = q.klag === 'rfoil2025' ? 2 : 0
  return v
}

// ============ INVISCID FUNCTIONS ==============

export function init_thermo(M: Mfoil): void {
  const q = M.param
  const gmi = q.gam - 1
  const rhoinf = M.oper.rho
  const Vinf = M.oper.Vinf
  const Minf = M.oper.Ma
  q.Vinf = Vinf
  q.Minf = Minf
  q.muinf = rhoinf * Vinf * M.geom.chord / M.oper.Re
  let finf = 1
  if (Minf > 0) {
    q.KTb = Math.sqrt(1 - Minf ** 2)
    q.KTl = Minf ** 2 / (1 + q.KTb) ** 2
    q.H0 = (1 + 0.5 * gmi * Minf ** 2) * Vinf ** 2 / (gmi * Minf ** 2) // stagnation enthalpy
    const Tr = 1 - 0.5 * Vinf ** 2 / q.H0 // freestream/stagnation temperature ratio
    finf = Tr ** 1.5 * (1 + q.Tsrat) / (Tr + q.Tsrat) // Sutherland's ratio
  }
  q.mu0 = q.muinf / finf // stagnation viscosity (Sutherland reference temperature is stagnation)
  q.rho0 = rhoinf * (1 + 0.5 * gmi * Minf ** 2) ** (1 / gmi) // stagnation density
}

export function solve_inviscid(M: Mfoil): void {
  M.oper.viscous = false
  init_thermo(M)
  build_gamma(M)
  M.isol.sgnue = new Float64Array(M.foil.N).fill(1) // do not distinguish the sign of ue if inviscid
  calc_force(M)
  M.glob.conv = true
}

// a.(first column) + b.(second column) of the 0,90-deg solutions at every node, unsigned
function combine(M: Mfoil, a: number, b: number): Float64Array {
  const { gamref, uewiref, sgnue } = M.isol
  const N = M.foil.N
  const Nw = M.oper.viscous ? M.wake.N : 0
  const u = new Float64Array(N + Nw)
  for (let i = 0; i < N; i++) u[i] = sgnue[i] * (gamref[2 * i] * a + gamref[2 * i + 1] * b)
  for (let i = 0; i < Nw; i++) u[N + i] = uewiref[2 * i] * a + uewiref[2 * i + 1] * b
  if (Nw > 0)
    u[N] = u[N - 1] // ensures continuity of upper surface and wake ue
  return u
}

// Inviscid tangential velocity at every node (+ in the streamwise direction)
export function get_ueinv(M: Mfoil): Float64Array {
  return combine(M, cosd(M.oper.alpha), sind(M.oper.alpha))
}

// Its derivative w.r.t. the angle of attack (per radian)
export function get_ueinv_alpha(M: Mfoil): Float64Array {
  return combine(M, -sind(M.oper.alpha), cosd(M.oper.alpha))
}

// Vortex strengths at the current angle of attack, from the 0 and 90 deg solutions. Those depend on the
// geometry only and are computed once: constant psi at each node, linear vorticity, Kutta condition at
// the TE, constant source/vortex panel across a TE gap.
export function build_gamma(M: Mfoil): void {
  const N = M.foil.N
  const X = M.foil.x
  const I = M.isol
  if (!I.LU) {
    const n1 = N + 1
    const [t, hTE, , tcp, tdp] = TE_info(X)
    I.nogap = Math.abs(hTE) < 1e-10 * M.geom.chord
    const [A, B] = airfoil_influence(X, tcp, tdp)
    // right-hand sides [rhs0, rhs90, -B]
    const nr = N + 1
    const rhs = new Float64Array(n1 * nr)
    for (let i = 0; i < N; i++) {
      rhs[i * nr] = -X[N + i]
      rhs[i * nr + 1] = X[i]
      for (let j = 0; j < N - 1; j++) rhs[i * nr + 2 + j] = -B[i * (N - 1) + j]
    }
    if (I.nogap) {
      // sharp TE: the first and last nodes coincide, and so do their equations. As in XFOIL, replace the
      // last one by zero internal velocity on the bisector, just inside the TE
      const ds = Math.min(Math.hypot(X[1] - X[0], X[N + 1] - X[N]), Math.hypot(X[N - 1] - X[N - 2], X[2 * N - 1] - X[2 * N - 2]))
      I.bis = Float64Array.of(0.5 * (X[0] + X[N - 1]) - 0.1 * ds * t[0], 0.5 * (X[N] + X[2 * N - 1]) - 0.1 * ds * t[1], t[0], t[1])
      const [a, b] = sharp_te_rows(X, I.bis)
      const r = N - 1
      A.set(a, r * n1)
      A[r * n1 + N] = 0
      rhs[r * nr] = -t[0]
      rhs[r * nr + 1] = -t[1]
      for (let j = 0; j < N - 1; j++) rhs[r * nr + 2 + j] = -b[j]
    }
    // Kutta condition
    A[N * n1] = 1
    A[N * n1 + N - 1] = 1
    I.LU = luFactor(A, n1)
    const g = luSolve(I.LU, rhs, nr) // the last row is the surface streamfunction
    I.gamref = new Float64Array(2 * N)
    I.Bp = new Float64Array(N * (N - 1))
    for (let i = 0; i < N; i++) {
      I.gamref.set(g.subarray(i * nr, i * nr + 2), 2 * i)
      I.Bp.set(g.subarray(i * nr + 2, i * nr + nr), i * (N - 1))
    }
  }
  const ca = cosd(M.oper.alpha)
  const sa = sind(M.oper.alpha)
  I.gam = new Float64Array(N)
  for (let i = 0; i < N; i++) I.gam[i] = I.gamref[2 * i] * ca + I.gamref[2 * i + 1] * sa
}

// Wake panels from the inviscid solution, and d(ue)/d(mass) from the influence of all sources: constant
// strength on the airfoil panels, two-piece linear on the wake panels
export function build_wake(M: Mfoil): void {
  const N = M.foil.N
  const X = M.foil.x
  const S = M.foil.s
  const I = M.isol
  const chord = M.geom.chord
  const Vinf = M.oper.Vinf
  const Nw = Math.ceil(N / 10 + 10 * M.geom.wakelen)
  const [t, , , tcp, tdp] = TE_info(X)
  const ds1 = 0.5 * (S[1] - S[0] + S[N - 1] - S[N - 2]) // first nominal wake panel size
  const sv = space_geom(ds1, M.geom.wakelen * chord, Nw)
  const tw = I.nogap ? t : [X[2 * N - 1] - X[N], -(X[N - 1] - X[0])]
  if (!(tw[0] > 0))
    throw new Error('Wrong wake direction; ensure airfoil points are CCW')
  const x0 = 0.5 * (X[0] + X[N - 1]) + 1e-5 * tw[0] * chord // first wake point, just behind the TE
  const z0 = 0.5 * (X[N] + X[2 * N - 1]) + 1e-5 * tw[1] * chord
  const [Xw, T, Cgam] = trace_wake(X, I.gam, tcp, tdp, Vinf * cosd(M.oper.alpha), Vinf * sind(M.oper.alpha), x0, z0, sv)
  M.wake = { N: Nw, x: Xw, s: sv.map(s => S[N - 1] + s), t: T }
  // inviscid ue in the wake at 0,90 deg
  I.uewiref = new Float64Array(2 * Nw)
  for (let i = 0; i < Nw; i++) {
    for (let k = 0; k < 2; k++) {
      let u = Vinf * T[k * Nw + i]
      for (let j = 0; j < N; j++) u += Cgam[i * N + j] * I.gamref[2 * j + k]
      I.uewiref[2 * i + k] = u
    }
  }
  I.alpha_wake = M.oper.alpha

  // F = d(unsigned ue)/d(source) [N+Nw, N+Nw-2]
  const n = N + Nw
  const m = n - 2
  const Bw = wake_source_stream(X, Xw)
  if (I.nogap)
    Bw.set(sharp_te_wake_row(Xw, I.bis), (N - 1) * (Nw - 1))
  const gw = luSolve(I.LU!, Bw, Nw - 1)
  const F = new Float64Array(n * m)
  for (let i = 0; i < N; i++) {
    F.set(I.Bp.subarray(i * (N - 1), (i + 1) * (N - 1)), i * m)
    for (let j = 0; j < Nw - 1; j++) F[i * m + N - 1 + j] = -gw[i * (Nw - 1) + j]
  }
  for (let i = 0; i < Nw; i++) {
    const f = F.subarray((N + i) * m, (N + i + 1) * m)
    for (let k = 0; k < N; k++) {
      const c = Cgam[i * N + k]
      const b = F.subarray(k * m, k * m + m)
      for (let j = 0; j < m; j++) f[j] += c * b[j]
    }
  }
  wake_source_velocity(X, Xw, T, F, N * m, m)
  F.copyWithin(N * m, (N - 1) * m, N * m) // first wake point has the same ue as the TE
  // d(ue)/d(mass) = F d(source)/d(mass), source = dm/ds on each panel
  const D = new Float64Array(n * n)
  for (let j = 0; j < m; j++) {
    const a = j < N - 1 ? j : j + 1 // first node of the panel
    const ds = j < N - 1 ? S[j + 1] - S[j] : sv[j - N + 2] - sv[j - N + 1]
    for (let i = 0; i < n; i++) {
      const f = F[i * m + j] / ds
      D[i * n + a] -= f
      D[i * n + a + 1] += f
    }
  }
  M.vsol.ue_mu = D
}

// Height (delta*) of dead air in the wake: cubic extrapolation of the TE gap (Drela, IBL for Blunt
// Trailing Edges, 1989, 89-2166-CP)
export function set_wake_gap(M: Mfoil): void {
  const [, hTE, dtdx0] = TE_info(M.foil.x)
  const flen = M.param.lwgap
  const dtdx = Math.min(Math.max(dtdx0, -3 / flen), 3 / flen) // clip TE thickness slope
  const Lw = flen * hTE
  M.vsol.wgap = M.wake.s.map((s) => {
    const xib = (s - M.wake.s[0]) / Lw
    return (Lw > 0 && xib <= 1) ? hTE * (1 + (2 + flen * dtdx) * xib) * (1 - xib) ** 2 : 0
  })
}

const range = (n: number, f: (i: number) => number) => Int32Array.from({ length: n }, (_, i) => f(i))

// Sets the stagnation point between nodes Istag and Istag+1, where the (positive) edge velocities are u0
// and u1, and all quantities that depend on it
export function set_stag(M: Mfoil, Istag: number, u0: number, u1: number): void {
  const N = M.foil.N
  const S = M.foil.s
  const X = M.foil.x
  const I = M.isol
  I.Istag = Istag
  I.uref = Float64Array.of(u0, u1)
  I.sgnue = new Float64Array(N).fill(-1, 0, Istag + 1).fill(1, Istag + 1)
  M.vsol.sgn = new Float64Array(N + M.wake.N).fill(1)
  M.vsol.sgn.set(I.sgnue)
  M.vsol.Is = [range(Istag + 1, i => Istag - i), range(N - Istag - 1, i => Istag + 1 + i), range(M.wake.N, i => N + i)]
  const den = u0 + u1
  const w1 = u1 / den
  const w2 = u0 / den
  const k = Istag + 1
  I.sstag = w1 * S[Istag] + w2 * S[k]
  I.xstag = Float64Array.of(w1 * X[Istag] + w2 * X[k], w1 * X[N + Istag] + w2 * X[N + k])
  const f = (S[k] - S[Istag]) / (den * den)
  I.sstag_ue = Float64Array.of(u1 * f, -u0 * f)
  I.xi = new Float64Array(N + M.wake.N)
  for (let i = 0; i < N; i++) I.xi[i] = Math.abs(S[i] - I.sstag)
  for (let i = 0; i < M.wake.N; i++) I.xi[N + i] = M.wake.s[i] - I.sstag
}
