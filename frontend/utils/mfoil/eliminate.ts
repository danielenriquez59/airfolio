// Newton step of the coupled viscous-inviscid system, from nfoil.py (references/nfoil/nfoil.py, MIT
// licence; full notice in geometry.ts).

import { luFactorInPlace, luSolve, subtractRows } from './linalg.ts'
import type { BLSystem } from './march.ts'
import { TLD, free_elim } from './residuals.ts'

const T = new Float64Array(6 * TLD)
const scale = new Float64Array(8)
const piv = new Int32Array(6)
const used = new Uint8Array(8)
const q4 = new Float64Array(4)

// Large arrays kept between calls (same size while the airfoil is the same)
let work = { N: 0, S: new Float64Array(0), W: new Float64Array(0), G: new Float64Array(0), piv: new Int32Array(0) }

export interface NewtonStep {
  dU: Float64Array // [N x 4]
  dUa: Float64Array // dU/d(alpha) [N x 4]
  dxt: Float64Array // [2 x 2]: transition locations, and their derivative w.r.t. alpha
}

// The three BL equations at each station are eliminated by a forward sweep that keeps one
// well-conditioned local unknown per station, leaving a dense system of size N+1 for the ue equation.
//   D [N x N]: d(ue)/d(mass), march order;  Rue: ue residual;  ua: d(ueinv)/d(alpha)
//   st0, st1: d(sstag)/d(ue) at the first lower/upper station
// Returns null if a system is singular.
export function eliminate(U: Float64Array, turb: Uint8Array, xi: Float64Array, nl: number, nu: number, nw: number, sys: BLSystem, D: Float64Array, Rue: Float64Array, st0: number, st1: number, ua: Float64Array): NewtonStep | null {
  const { R, A, B, C, Jp, Bu, jt, Rt, At, Bt, Ct } = sys
  const N = nl + nu + nw
  const nf = nl + nu
  const n1 = N + 1
  const L = N + 2
  const ks = N // columns of d(sstag) and of the constant term
  const kc = N + 1
  if (work.N !== N)
    work = { N, S: new Float64Array(4 * N * L), W: new Float64Array(N * (N + 3)), G: new Float64Array(n1 * n1), piv: new Int32Array(n1) }
  const { W, G } = work
  // S[(4j + k) L + c]: dU[j, k] as a linear function of the retained unknowns c, and of ks, kc
  const S = work.S.fill(0)
  const Sx = [new Float64Array(L), new Float64Array(L)] // the same for the transition locations

  // S row = q4 . (rows of station j-1), over the active columns
  const combine = (row: Float64Array, j: number, c0: number) => {
    const p = S.subarray(4 * (j - 1) * L, 4 * j * L)
    const q0 = q4[0]
    const q1 = q4[1]
    const q2 = q4[2]
    const q3 = q4[3]
    for (let c = c0; c < j; c++) row[c] = q0 * p[c] + q1 * p[L + c] + q2 * p[2 * L + c] + q3 * p[3 * L + c]
    for (let c = ks; c <= kc; c++) row[c] = q0 * p[c] + q1 * p[L + c] + q2 * p[2 * L + c] + q3 * p[3 * L + c]
  }
  const Srow = (j: number, k: number) => S.subarray((4 * j + k) * L, (4 * j + k + 1) * L)

  for (let si = 0; si < 3; si++) {
    const o = si === 0 ? 0 : si === 1 ? nl : nf
    const n = si === 0 ? nl : si === 1 ? nu : nw
    const c0 = si === 2 ? 0 : o // first active column
    let i0 = 2
    if (si < 2) {
      for (let i = 0; i < 6; i++)
        for (let k = 0; k < 8; k++) T[TLD * i + k] = Jp[48 * si + 8 * i + k]

      for (let k = 0; k < 8; k++) scale[k] = U[4 * o + k]
      scale[2] = 1
      scale[6] = 1
      if (!free_elim(T, 6, 8, scale, piv, used))
        return null
      let c = o
      for (let k = 0; k < 8; k++) {
        if (!used[k]) {
          S[(4 * o + k) * L + c] = 1
          for (let r = 0; r < 6; r++) S[(4 * o + piv[r]) * L + c] = -T[TLD * r + k]
          c++
        }
      }
      for (let r = 0; r < 6; r++) {
        let a = 0
        let b = 0
        for (let m = 0; m < 6; m++) {
          a -= T[TLD * r + 8 + m] * C[3 * o + m]
          b -= T[TLD * r + 8 + m] * R[3 * o + m]
        }
        S[(4 * o + piv[r]) * L + ks] = a
        S[(4 * o + piv[r]) * L + kc] = b
      }
    }
    else {
      for (let a = 0; a < 3; a++) {
        const row = Srow(o, a)
        for (let k = 0; k < 4; k++) {
          const f = B[12 * o + 4 * a + k]
          const g = Bu[4 * a + k]
          const sl = Srow(nl - 1, k)
          const su = Srow(nf - 1, k)
          for (let c = 0; c < L; c++) row[c] -= f * sl[c] + g * su[c]
        }
        row[kc] -= R[3 * o + a]
      }
      S[(4 * o + 3) * L + o] = 1
      i0 = 1
    }
    for (let i = i0; i < n; i++) {
      const j = o + i
      for (let k = 0; k < 4; k++) scale[k] = U[4 * j + k]
      if (si < 2 && j === jt[si]) {
        // transition station: 4 equations, unknowns U and xt
        for (let a = 0; a < 4; a++)
          for (let k = 0; k < 5; k++) T[TLD * a + k] = At[20 * si + 5 * a + k]

        scale[4] = xi[j] - xi[j - 1]
        if (!free_elim(T, 4, 5, scale, piv, used))
          return null
        let fr = 4
        for (let k = 0; k < 4; k++) {
          if (!used[k])
            fr = k
        }
        if (fr < 4)
          S[(4 * j + fr) * L + j] = 1
        else
          Sx[si][j] = 1
        for (let r = 0; r < 4; r++) {
          const row = piv[r] < 4 ? Srow(j, piv[r]) : Sx[si]
          for (let k = 0; k < 4; k++) {
            let q = 0
            for (let m = 0; m < 4; m++) q -= T[TLD * r + 5 + m] * Bt[16 * si + 4 * m + k]
            q4[k] = q
          }
          combine(row, j, c0)
          for (let m = 0; m < 4; m++) {
            row[ks] -= T[TLD * r + 5 + m] * Ct[4 * si + m]
            row[kc] -= T[TLD * r + 5 + m] * Rt[4 * si + m]
          }
          row[j] = -T[TLD * r + fr]
        }
        continue
      }
      for (let a = 0; a < 3; a++)
        for (let k = 0; k < 4; k++) T[TLD * a + k] = A[12 * j + 4 * a + k]

      if (!turb[j])
        scale[2] = 1
      if (!free_elim(T, 3, 4, scale, piv, used))
        return null
      let f = 0
      for (let k = 0; k < 4; k++) {
        if (!used[k])
          f = k
      }
      S[(4 * j + f) * L + j] = 1
      for (let r = 0; r < 3; r++) {
        const row = Srow(j, piv[r])
        for (let k = 0; k < 4; k++) {
          let q = 0
          for (let m = 0; m < 3; m++) q -= T[TLD * r + 4 + m] * B[12 * j + 4 * m + k]
          q4[k] = q
        }
        combine(row, j, c0)
        for (let m = 0; m < 3; m++) {
          row[ks] -= T[TLD * r + 4 + m] * C[3 * j + m]
          row[kc] -= T[TLD * r + 4 + m] * R[3 * j + m]
        }
        row[j] = -T[TLD * r + f]
      }
    }
  }

  // dense system: d(ue) - D d(mass) = -Rue, d(mass) = ds d(ue) + ue d(ds)
  // W: d(mass) by the retained unknowns, padded with zero rows to a multiple of 4
  const rhs = new Float64Array(2 * n1)
  const X = new Float64Array(2 * N)
  for (let j = 0; j < N; j++) {
    const d = U[4 * j + 1]
    const u = U[4 * j + 3]
    const s1 = Srow(j, 1)
    const s3 = Srow(j, 3)
    for (let c = 0; c < N; c++) W[j * N + c] = d * s3[c] + u * s1[c]
    X[2 * j] = d * s3[ks] + u * s1[ks]
    X[2 * j + 1] = d * s3[kc] + u * s1[kc]
  }
  for (let i = 0; i < N; i++) {
    const g = G.subarray(i * n1, i * n1 + n1)
    const s3 = Srow(i, 3)
    for (let c = 0; c < N; c++) g[c] = s3[c]
    const Di = D.subarray(i * N, i * N + N)
    let dx0 = 0
    let dx1 = 0
    for (let j = 0; j < N; j++) {
      dx0 += Di[j] * X[2 * j]
      dx1 += Di[j] * X[2 * j + 1]
    }
    g[N] = s3[ks] - dx0
    rhs[2 * i] = -Rue[i] - (s3[kc] - dx1)
    rhs[2 * i + 1] = ua[i]
  }
  // G -= D W, over the nonzero columns a..e-1 of four rows of W at a time
  const spare = new Float64Array(n1) // stands in for the second row of an odd count
  for (let j = 0; j < N; j += 4) {
    const a = (j >= nl && j + 4 <= nf) ? nl : 0
    const e = Math.min(j + 5, N)
    const w0 = W.subarray(j * N, (j + 1) * N)
    const w1 = W.subarray((j + 1) * N, (j + 2) * N)
    const w2 = W.subarray((j + 2) * N, (j + 3) * N)
    const w3 = W.subarray((j + 3) * N, (j + 4) * N)
    const d = (i: number, q: number) => ((i < N && j + q < N) ? D[i * N + j + q] : 0)
    for (let i = 0; i < N; i += 2) {
      const gb = i + 1 < N ? G.subarray((i + 1) * n1, (i + 2) * n1) : spare
      subtractRows(G.subarray(i * n1, (i + 1) * n1), gb, w0, w1, w2, w3, d(i, 0), d(i, 1), d(i, 2), d(i, 3), d(i + 1, 0), d(i + 1, 1), d(i + 1, 2), d(i + 1, 3), a, e)
    }
  }
  const g = G.subarray(N * n1, n1 * n1).fill(0)
  for (let c = 0; c < 2; c++) {
    g[c] = -st0 * S[3 * L + c]
    g[nl + c] = -st1 * S[(4 * nl + 3) * L + nl + c]
  }
  g[N] = 1 - st0 * S[3 * L + ks] - st1 * S[(4 * nl + 3) * L + ks]
  rhs[2 * N] = st0 * S[3 * L + kc] + st1 * S[(4 * nl + 3) * L + kc]
  if (!luFactorInPlace(G, n1, work.piv))
    return null
  const y = luSolve({ n: n1, lu: G, piv: work.piv }, rhs, 2)

  const dU = new Float64Array(4 * N)
  const dUa = new Float64Array(4 * N)
  for (let j = 0; j < N; j++) {
    const e = Math.min(Math.max(j + 1, ((j >= nl && j < nf) ? nl : 0) + 2), N)
    for (let k = 0; k < 4; k++) {
      const s = Srow(j, k)
      let a = s[kc] + s[ks] * y[2 * N]
      let b = s[ks] * y[2 * N + 1]
      for (let c = 0; c < e; c++) {
        a += s[c] * y[2 * c]
        b += s[c] * y[2 * c + 1]
      }
      dU[4 * j + k] = a
      dUa[4 * j + k] = b
    }
  }
  const dxt = new Float64Array(4)
  for (let si = 0; si < 2; si++) {
    if (jt[si] < 0)
      continue
    for (let c = 0; c <= N; c++) {
      dxt[2 * si] += Sx[si][c] * y[2 * c]
      dxt[2 * si + 1] += Sx[si][c] * y[2 * c + 1]
    }
    dxt[2 * si] += Sx[si][kc]
  }
  return { dU, dUa, dxt }
}
