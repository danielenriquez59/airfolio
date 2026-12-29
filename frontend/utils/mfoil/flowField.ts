// Velocity around the airfoil at one solved point: port of NFoil's taichi_fields.py
// (references/nfoil/taichi_fields.py), MIT licence, Copyright (C) 2026 Cayetano Martínez-Muriel;
// full notice in geometry.ts.

import type { MfoilFlow } from './index.ts'

/** nx by nz nodes, both ends included; zMin > zMax lists the rows top-down */
export interface FlowGrid {
  xMin: number
  xMax: number
  zMin: number
  zMax: number
  nx: number
  nz: number
}

/** Default map view. Even counts keep nodes off the chord line, where a sharp TE lies */
export const HOME: FlowGrid = { xMin: -0.5, xMax: 1.5, zMin: 0.5, zMax: -0.5, nx: 200, nz: 100 }

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

/** 2:1 view of the given width with point (x, z) at fractions (fx, fz) from its top left; its centre stays inside HOME */
export function viewAt(width: number, x: number, z: number, fx: number, fz: number): FlowGrid {
  const w = clamp(width, 0.02, 2 * (HOME.xMax - HOME.xMin))
  const h = w / 2
  const cx = clamp(x + (0.5 - fx) * w, HOME.xMin, HOME.xMax)
  const cz = clamp(z + (fz - 0.5) * h, HOME.zMax, HOME.zMin)
  return { ...HOME, xMin: cx - w / 2, xMax: cx + w / 2, zMin: cz + h / 2, zMax: cz - h / 2 }
}

/** Typed color bounds, '' when empty */
export interface TypedRange { min: number | ''; max: number | '' }

/** Typed bounds replace the automatic ones, unless that leaves min >= max */
export function colorRange(auto: { min: number; max: number }, typed: TypedRange): { min: number; max: number } {
  const min = Number.isFinite(typed.min) ? typed.min as number : auto.min
  const max = Number.isFinite(typed.max) ? typed.max as number : auto.max
  return min < max ? { min, max } : auto
}

function insideAirfoil(x: number[], z: number[], px: number, pz: number): boolean {
  let inside = false
  for (let i = 0, j = x.length - 1; i < x.length; j = i++) {
    if ((z[i] > pz) !== (z[j] > pz) && px < x[i] + (pz - z[i]) / (z[j] - z[i]) * (x[j] - x[i]))
      inside = !inside
  }
  return inside
}

/** Velocity (V∞ = 1) at the grid nodes, node (i, j) at j*nx + i; mask is 1, and the velocity 0, inside the airfoil */
export function flowField(flow: MfoilFlow, grid: FlowGrid): { u: Float64Array; w: Float64Array; mask: Uint8Array } {
  // Not the solver's panel kernels: evaluating all panels as one polyline shares the logs and needs a single
  // atan2 per panel. The polyline is the airfoil, the trailing-edge panel, a zero-strength link and the wake.
  const { x, z, gamma: G, sigma, tcp, tdp } = flow
  const N = x.length
  const X = [...x, x[0], ...flow.wakeX]
  const Z = [...z, z[0], ...flow.wakeZ]
  const m = X.length - 1
  const [tx, tz, di, g, dg, s] = Array.from({ length: 6 }, () => new Float64Array(m)) // unit tangent, 1/length, strengths
  for (let k = 0; k < m; k++) {
    const d = Math.hypot(X[k + 1] - X[k], Z[k + 1] - Z[k])
    if (d < 1e-15) // sharp trailing edge
      continue
    di[k] = 1 / d
    tx[k] = (X[k + 1] - X[k]) / d
    tz[k] = (Z[k + 1] - Z[k]) / d
    if (k < N - 1) {
      g[k] = G[k]
      dg[k] = G[k + 1] - G[k]
      s[k] = sigma[k]
    }
    else if (k === N - 1) {
      g[k] = 0.5 * tdp * (G[0] - G[N - 1])
      s[k] = 0.5 * tcp * (G[N - 1] - G[0])
    }
    else if (k > N) {
      s[k] = sigma[k - 2]
    }
  }

  const { xMin, xMax, zMin, zMax, nx, nz } = grid
  const u = new Float64Array(nx * nz)
  const w = new Float64Array(nx * nz)
  const mask = new Uint8Array(nx * nz)
  const a = flow.alpha * Math.PI / 180
  const c = 1 / (2 * Math.PI)
  const logr = (r2: number) => (r2 < 1e-18 ? 0 : 0.5 * Math.log(r2))
  for (let j = 0; j < nz; j++) {
    const pz = zMin + j * (zMax - zMin) / (nz - 1)
    for (let i = 0; i < nx; i++) {
      const px = xMin + i * (xMax - xMin) / (nx - 1)
      const q = j * nx + i
      if (insideAirfoil(x, z, px, pz)) {
        mask[q] = 1
        continue
      }
      let vx = 0
      let vz = 0
      let ax = px - X[0]
      let az = pz - Z[0]
      let la = logr(ax * ax + az * az)
      for (let k = 0; k < m; k++) {
        const bx = px - X[k + 1]
        const bz = pz - Z[k + 1]
        const lb = logr(bx * bx + bz * bz)
        const dt = Math.atan2(ax * bz - az * bx, ax * bx + az * bz) // angle the panel subtends
        const dl = la - lb
        const xp = ax * tx[k] + az * tz[k]
        const zp = az * tx[k] - ax * tz[k]
        // panel-axes velocity of the linear vortex g..g+dg and the constant source s
        const up = g[k] * dt + dg[k] * (xp * dt - zp * dl) * di[k] + s[k] * dl
        const wp = -g[k] * dl + dg[k] * (1 - (xp * dl + zp * dt) * di[k]) + s[k] * dt
        vx += up * tx[k] - wp * tz[k]
        vz += up * tz[k] + wp * tx[k]
        ax = bx
        az = bz
        la = lb
      }
      u[q] = Math.cos(a) + c * vx
      w[q] = Math.sin(a) + c * vz
    }
  }
  return { u, w, mask }
}
