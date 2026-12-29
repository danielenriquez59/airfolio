// Boundary-layer kernels against nfoil.py, at states from attached to separated, for three parameter sets:
// default at Mach 0 and 0.3, and the thick-airfoil model at Mach 0.2.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CTEQ, DE, US, blvar, newV } from '../../utils/mfoil/closures.ts'
import { bldif, first_crossing, interval_amp, transition } from '../../utils/mfoil/residuals.ts'
import { pair_system } from '../../utils/mfoil/march.ts'
import { assertClose, flat, loadFixture } from './helpers.ts'

const F = loadFixture('kernels')
const params = (c: any) => flat(F.P[c.p])
function variables(U: ArrayLike<number>, turb: boolean, wake: boolean, P: Float64Array) {
  const V = newV()
  blvar(V, U[0], U[1], U[2], U[3], turb, wake, P)
  return V
}
// values and derivatives of one kernel differ by many orders of magnitude and some cancel: the absolute
// tolerance is relative to the largest entry
function check(actual: Float64Array, expected: any, label: string) {
  const e = flat(expected)
  assertClose(actual, e, { rtol: 1e-11, atol: 1e-13 * Math.max(...e.map(Math.abs)), label })
}

describe('kernels', () => {
  it('blvar: secondary variables', () => {
    assert.equal(F.blvar.length, 45)
    for (const c of F.blvar) {
      const V = variables(c.U, c.turb, c.wake, params(c))
      for (let r = 0; r < 60; r += 5) {
        if (c.turb || ![US, CTEQ, DE].includes(r)) // not set in laminar flow
          check(V.subarray(r, r + 5), c.V.slice(r, r + 5), `${c.p} ${c.U} row ${r / 5}`)
      }
    }
  })

  it('bldif: residuals and Jacobians over an interval', () => {
    for (const c of F.bldif) {
      const P = params(c)
      const [R, A1, A2, Rx] = [3, 12, 12, 6].map(n => new Float64Array(n))
      bldif(R, A1, A2, Rx, variables(c.U1, c.turb, c.wake, P), variables(c.U2, c.turb, c.wake, P), flat(c.U1), flat(c.U2), c.x[0], c.x[1], c.g[0], c.g[1], c.turb, c.wake, false, P)
      const l = `${c.p} turb ${c.turb} wake ${c.wake} ${c.U1}`
      check(R, c.R, `R ${l}`)
      check(A1, c.A1, `A1 ${l}`)
      check(A2, c.A2, `A2 ${l}`)
      check(Rx, c.Rx, `Rx ${l}`)
    }
  })

  it('transition: residuals and Jacobians with xt as an unknown', () => {
    for (const c of F.transition) {
      const P = params(c)
      const [R, A1, A2, Rx] = [4, 16, 20, 8].map(n => new Float64Array(n))
      transition(R, A1, A2, Rx, variables(c.U1, false, false, P), variables(c.U2, true, false, P), flat(c.U1), flat(c.U2), c.x[0], c.x[1], c.x[2], P)
      check(R, c.R, 'R')
      check(A1, c.A1, 'A1')
      check(A2, c.A2, 'A2')
      check(Rx, c.Rx, 'Rx')
    }
  })

  it('amplification over an interval and first crossing of ncrit', () => {
    for (const c of F.amp) {
      const P = params(c)
      const V1 = variables(c.U1, false, false, P)
      const n = new Float64Array(2)
      interval_amp(V1, flat(c.U1), variables(c.U2, false, false, P), flat(c.U2), 0.002, P, n)
      assertClose(n, [c.n2, 0], { rtol: 1e-11, label: 'n2' })
      assertClose(first_crossing(V1, flat(c.U1), flat(c.U2), 0.05, P), c.w, { rtol: 1e-10, label: 'w' })
    }
  })

  it('pair_system: similarity station and first interval', () => {
    for (const c of F.pair) {
      const [R, J, Rx] = [6, 48, 6].map(n => new Float64Array(n))
      pair_system(flat(c.U1), flat(c.U2), c.x[0], c.x[1], params(c), R, J, Rx, newV(), newV(), -1)
      check(R, c.R, 'R')
      check(J, c.J, 'J')
      check(Rx, c.Rx, 'Rx')
    }
  })
})
