import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PolarInput } from '../../utils/mfoil/extendPolar.ts'
import { extendPolar } from '../../utils/mfoil/extendPolar.ts'
import { assertClose, loadFixture } from './helpers.ts'

// JSON has no NaN: the exporter writes null
const nan = (v: (number | null)[]) => v.map(q => q ?? Number.NaN)
const cases = loadFixture('extendPolar').cases.map((c: any) => ({
  ...c,
  input: { ...c.input, cl: nan(c.input.cl), cd: nan(c.input.cd), cm: nan(c.input.cm) },
}))

for (const c of cases) {
  describe(`extendPolar ${c.name}`, () => {
    const E = c.expected
    const loops = {
      'lower surface first': c.coords,
      'upper surface first': { x: [...c.coords.x].reverse(), y: [...c.coords.y].reverse() },
    }
    for (const [label, coords] of Object.entries(loops)) {
      it(`matches NFoil, coordinates ${label}`, (t) => {
        const r = extendPolar(c.input, coords, c.opts)
        const errs = (['alpha', 'cl', 'cd', 'cm', 'join', 'cdmax'] as const).map(k =>
          `${k} ${assertClose(r[k], E[k], { atol: 1e-9, rtol: 0, label: k }).toExponential(2)}`)
        assert.deepEqual(r.computed, E.computed)
        assert.deepEqual(r.stall, nan(E.stall))
        t.diagnostic(`worst abs err: ${errs.join(', ')}`)
      })
    }
  })
}

describe('extendPolar errors', () => {
  const { input, coords } = cases[0]
  const keep = (f: (alpha: number) => boolean): PolarInput => ({
    ...input,
    converged: input.alpha.map((a: number, i: number) => input.converged[i] && f(a)),
  })
  const range = /must include converged points from -2 to 6 degrees/

  it('rejects too few points', () => {
    assert.throws(() => extendPolar(keep(a => [-2, 0, 3, 6].includes(a)), coords), range)
  })
  it('rejects a polar that does not cover -2 to 6 degrees', () => {
    assert.throws(() => extendPolar(keep(a => a >= -1), coords), range)
    assert.throws(() => extendPolar(keep(a => a <= 5), coords), range)
  })
  it('rejects too few points between the joins', () => {
    const p = { alpha: [-9, -5, 1, 5, 9], cl: [-0.5, -1, 1, 0.5, 0.4], cd: Array(5).fill(0.01), cm: Array(5).fill(0) }
    assert.throws(() => extendPolar(p, coords), /Too few computed points between the joins/)
  })
})
