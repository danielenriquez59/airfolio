// Geometry and paneling functions of nfoil.py (references/nfoil/nfoil.py 2.0.0; the references folder is
// git-ignored, not part of the repository), with the Python names. The other files here port the rest of
// nfoil.py under this same licence:
//
// nfoil.py: a Numba-accelerated class and methods for subsonic airfoil analysis
//
// Original work Copyright (C) 2023 Krzysztof J. Fidkowski
// Modified work Copyright (C) 2026 Cayetano Martínez-Muriel
//
// Permission is hereby granted, free of charge, to any person
// obtaining a copy of this software and associated documentation files
// (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge,
// publish, distribute, sublicense, and/or sell copies of the Software,
// and to permit persons to whom the Software is furnished to do so,
// subject to the following conditions:
//
// The above copyright notice and this permission notice shall be
// included in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
// EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS
// BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN
// ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
// CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
// Array conventions: see types.ts.

import type { Mfoil, Panel } from './types.ts'
import { newMfoilState } from './types.ts'
import type { PP } from './linalg.ts'
import { cubicSpline, norm2, ppEval } from './linalg.ts'

// ============ UTILITY ==============

export function sind(alpha: number): number {
  return Math.sin(alpha * Math.PI / 180)
}

export function cosd(alpha: number): number {
  return Math.cos(alpha * Math.PI / 180)
}

// np.linspace(a, b, num): i*step + a, last point exactly b
export function linspace(a: number, b: number, num: number): Float64Array {
  const y = new Float64Array(num)
  const step = (b - a) / (num - 1)
  for (let i = 0; i < num; i++) y[i] = i * step + a
  y[num - 1] = b
  return y
}

// Trailing-edge information [t, hTE, dtdx, tcp, tdp]: bisector, gap, thickness slope, and |t x p|, t . p for
// the unit vector p along the TE panel (they set its source and vortex strengths)
export function TE_info(X: Float64Array): [Float64Array, number, number, number, number] {
  const n = X.length / 2
  let t1 = Float64Array.of(X[0] - X[1], X[n] - X[n + 1]) // lower tangent vector
  t1 = t1.map(v => v / norm2(t1))
  let t2 = Float64Array.of(X[n - 1] - X[n - 2], X[2 * n - 1] - X[2 * n - 2]) // upper tangent vector
  t2 = t2.map(v => v / norm2(t2))
  let t = Float64Array.of(0.5 * (t1[0] + t2[0]), 0.5 * (t1[1] + t2[1])) // average tangent; gap bisector
  t = t.map(v => v / norm2(t))
  const s = Float64Array.of(X[n - 1] - X[0], X[2 * n - 1] - X[n]) // lower to upper connector vector
  const hTE = -s[0] * t[1] + s[1] * t[0] // TE gap
  const dtdx = t1[0] * t2[1] - t2[0] * t1[1] // sin(theta between t1,t2) approx dt/dx
  const ns = norm2(s)
  if (ns < 1e-15)
    return [t, hTE, dtdx, 0, 1] // zero gap: panel direction taken normal to the bisector
  const p = Float64Array.of(s[0] / ns, s[1] / ns) // unit vector along TE panel
  const tcp = Math.abs(t[0] * p[1] - t[1] * p[0])
  const tdp = t[0] * p[0] + t[1] * p[1]
  return [t, hTE, dtdx, tcp, tdp]
}

// ============ GEOMETRY ==============

export function space_geom(dx0: number, L: number, Np: number): Float64Array {
  if (!(Np > 1))
    throw new Error('Need at least two points for spacing.')
  const N = Np - 1 // number of intervals
  const d = L / dx0
  const a = N * (N - 1) * (N - 2) / 6
  const b = N * (N - 1) / 2
  const c = N - d
  const disc = Math.max(b * b - 4 * a * c, 0)
  let r = 1 + (-b + Math.sqrt(disc)) / (2 * a)
  for (let k = 0; k < 10; k++) {
    const R = r ** N - 1 - d * (r - 1)
    const R_r = N * r ** (N - 1) - d
    const dr = -R / R_r
    if (Math.abs(dr) < 1e-6)
      break
    r -= R / R_r
  }
  const x = new Float64Array(Np)
  for (let i = 0; i < N; i++) x[i + 1] = x[i] + dx0 * r ** i
  return x
}

// Number of points at the start of the loop that lie on a blunt trailing-edge base; at(i) is point i
function corner(at: (i: number) => [number, number], n: number, xte: number, c: number): number {
  let k = 0
  while (k < Math.floor(n / 4) && at(k)[0] > xte - 0.02 * c) {
    const [x0, z0] = at(k)
    const [x1, z1] = at(k + 1)
    if (Math.abs(z1 - z0) <= 2 * Math.abs(x1 - x0))
      break // no longer on the base
    k++
  }
  return k
}

// Removes points on a blunt trailing-edge base from a [2, n] loop: the solver models the base with a
// panel, so the contour must start and end at the corners
export function open_base(X: Float64Array): Float64Array {
  const n = X.length / 2
  const xs = X.subarray(0, n)
  const xte = Math.max(...xs)
  const c = xte - Math.min(...xs)
  const i = corner(k => [X[k], X[n + k]], n, xte, c)
  const j = n - corner(k => [X[n - 1 - k], X[2 * n - 1 - k]], n, xte, c)
  if ((i > 0 || j < n) && Math.hypot(X[j - 1] - X[i], X[n + j - 1] - X[n + i]) > 1e-3 * c)
    return Float64Array.from([...X.subarray(i, j), ...X.subarray(n + i, n + j)])
  return X
}

// X: [2, n] point loop (x row, then z row); copied, and flipped if needed so that it runs from the lower to
// the upper trailing edge
export function set_coords(M: Mfoil, X: Float64Array): void {
  const n = X.length / 2
  let A = 0
  for (let i = 0; i < n - 1; i++) A += (X[i + 1] - X[i]) * (X[n + i + 1] + X[n + i])
  const Xc = new Float64Array(2 * n)
  for (let i = 0; i < n; i++) {
    const k = A < 0 ? n - 1 - i : i // np.fliplr
    Xc[i] = X[k]
    Xc[n + i] = X[n + k]
  }
  const Xp = M.geom.xpoint = open_base(Xc)
  const m = M.geom.npoint = Xp.length / 2
  const xs = Xp.subarray(0, m)
  const chord = M.geom.chord = Math.max(...xs) - Math.min(...xs)
  // not in nfoil.py, which fails on these: a crossed or almost closed TE is opened to a 1e-4 chord gap, with
  // thickness added linearly in x from the LE. An exactly closed one is solved as a sharp TE.
  const gap = Xp[2 * m - 1] - Xp[m]
  if (gap < 1e-7 * chord && Math.abs(gap) > 1e-11 * chord) {
    const ile = xs.indexOf(Math.min(...xs))
    for (let i = 0; i < m; i++)
      Xp[m + i] += Math.sign(i - ile) * 0.5 * (1e-4 * chord - gap) * (Xp[i] - Xp[ile]) / chord
  }
}

// shortcut: the stgt (target s values) option is dropped; nfoil() always passes None
export function spline_curvature(Xin: Float64Array, N: number, Ufac: number, TEfac: number): [Float64Array, Float64Array, Float64Array] {
  const xs = Xin.subarray(0, Xin.length / 2)
  const xmin = Math.min(...xs)
  const xmax = Math.max(...xs)

  const PP = spline2d(Xin)

  // curvature-based spacing on geom
  const nfine = 501
  let s = linspace(0, PP.X.x[PP.X.x.length - 1], nfine)
  const xyfine = splineval(PP, s)
  const PPfine = spline2d(xyfine)

  s = PPfine.X.x
  const m = nfine - 1
  const cx = PPfine.X.c
  const cy = PPfine.Y.c
  const sk = new Float64Array(nfine)
  const [xq, wq] = quadseg()
  for (let i = 0; i < nfine - 1; i++) {
    const ds = s[i + 1] - s[i]
    let dot = 0
    for (let q = 0; q < 5; q++) {
      const st = xq[q] * ds
      const xss = 6.0 * cx[i] * st + 2.0 * cx[m + i]
      const yss = 6.0 * cy[i] * st + 2.0 * cy[m + i]
      dot += wq[q] * Math.sqrt(xss * xss + yss * yss)
    }
    let skint = 0.01 * Ufac + 0.5 * dot * ds
    // force TE resolution
    const xx = (0.5 * (xyfine[i] + xyfine[i + 1]) - xmin) / (xmax - xmin) // close to 1 means at TE
    skint = skint + TEfac * 0.5 * Math.exp(-100 * (1.0 - xx))
    sk[i + 1] = sk[i] + skint
  }
  // offset by fraction of average to avoid problems with zero curvature
  let sum = 0
  for (let i = 0; i < nfine; i++) sum += sk[i]
  const off = 2.0 * sum / nfine
  for (let i = 0; i < nfine; i++) sk[i] = sk[i] + off
  // arclength values at points (sk is increasing, so min/max are its ends)
  const skl = linspace(sk[0], sk[nfine - 1], N)
  s = ppEval(cubicSpline(sk, s), skl)
  return [splineval(PPfine, s), s, splinetan(PPfine, s)]
}

export interface PP2 { X: PP; Y: PP }

export function spline2d(X: Float64Array): PP2 {
  const N = X.length / 2
  const x = X.subarray(0, N)
  const z = X.subarray(N)
  const S = new Float64Array(N)
  const Snew = new Float64Array(N)
  for (let i = 1; i < N; i++) S[i] = S[i - 1] + Math.hypot(X[i] - X[i - 1], X[N + i] - X[N + i - 1])
  let PPX = cubicSpline(S, x)
  let PPY = cubicSpline(S, z)

  // re-integrate to true arclength via several passes
  const [xq, wq] = quadseg()
  const m = N - 1
  for (let ipass = 0; ipass < 10; ipass++) {
    let change = 0
    for (let i = 0; i < N - 1; i++) {
      const ds = S[i + 1] - S[i]
      let sint = 0
      for (let q = 0; q < 5; q++) {
        const st = xq[q] * ds
        const xsv = 3.0 * PPX.c[i] * st * st + 2.0 * PPX.c[m + i] * st + PPX.c[2 * m + i]
        const ysv = 3.0 * PPY.c[i] * st * st + 2.0 * PPY.c[m + i] * st + PPY.c[2 * m + i]
        sint += wq[q] * Math.sqrt(xsv * xsv + ysv * ysv)
      }
      Snew[i + 1] = Snew[i] + sint * ds
      change = Math.max(change, Math.abs(sint * ds - ds))
    }
    S.set(Snew)
    PPX = cubicSpline(S, x)
    PPY = cubicSpline(S, z)
    if (change < 1e-13 * S[m])
      break
  }
  return { X: PPX, Y: PPY }
}

// returns [2, len(S)]
export function splineval(PP: PP2, S: ArrayLike<number>): Float64Array {
  const out = new Float64Array(2 * S.length)
  out.set(ppEval(PP.X, S))
  out.set(ppEval(PP.Y, S), S.length)
  return out
}

export function splinetan(PP: PP2, S: ArrayLike<number>): Float64Array {
  const out = new Float64Array(2 * S.length)
  out.set(ppEval(PP.X, S, 1))
  out.set(ppEval(PP.Y, S, 1), S.length)
  return out
}

export function quadseg(): [Float64Array, Float64Array] {
  return [
    Float64Array.of(0.046910077030668, 0.230765344947158, 0.500000000000000, 0.769234655052842, 0.953089922969332),
    Float64Array.of(0.118463442528095, 0.239314335249683, 0.284444444444444, 0.239314335249683, 0.118463442528095),
  ]
}

// ============ PANELING ==============

// clear_solution(M) is not ported: make_panels only runs on a fresh state in newMfoil
export function make_panels(M: Mfoil, npanel: number): void {
  const Ufac = 2 // uniformity factor (higher, more uniform paneling)
  const TEfac = 0.1 // trailing-edge factor (higher, more TE resolution)
  const foil: Panel = M.foil
  ;[foil.x, foil.s, foil.t] = spline_curvature(M.geom.xpoint, npanel + 1, Ufac, TEfac)
  foil.N = foil.s.length
}

// nfoil(coords=X, npanel=npanel): X is the [2, n] point loop, flat row-major
export function newMfoil(coords: Float64Array, npanel = 199): Mfoil {
  const M = newMfoilState()
  set_coords(M, coords)
  make_panels(M, npanel)
  return M
}
