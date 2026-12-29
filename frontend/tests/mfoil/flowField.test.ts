// Flow field from the solver's own flow data against the numpy version of NFoil's taichi_fields.py.
// Fixture: references/nfoil/tests/export_flow_field.py
import { it } from 'node:test'
import assert from 'node:assert/strict'
import type { MfoilPoint } from '../../utils/mfoil/index.ts'
import { solvePolar } from '../../utils/mfoil/index.ts'
import { HOME, colorRange, flowField, viewAt } from '../../utils/mfoil/flowField.ts'
import { assertClose, loadFixture } from './helpers.ts'

const { coords, Re, Ma, alpha, npanel } = loadFixture('naca2412_blunt_a4').input
const n = coords.length / 2
const le = 60 // the fixture loop has 61 points per surface
const pts: MfoilPoint[] = []
solvePolar({
  upperX: coords.slice(0, le + 1),
  upperY: coords.slice(n, n + le + 1),
  lowerX: coords.slice(le, n),
  lowerY: coords.slice(n + le),
  reynolds: Re,
  mach: Ma,
  ncrit: 9,
  alphas: [alpha, 90],
  npanel,
}, p => pts.push(p))
const flow = pts[0].flow!

it('matches the Python velocities near the surface, in the wake and far away', (t) => {
  let worst = 0
  let compared = 0
  for (const { u, w, ...grid } of loadFixture('flowField')) {
    const f = flowField(flow, grid)
    const out = (a: ArrayLike<number>) => Array.from(a).filter((_, q) => !f.mask[q])
    compared += out(u).length
    worst = Math.max(worst, assertClose(out(f.u), out(u), { rtol: 0, atol: 1e-9, label: 'u' }), assertClose(out(f.w), out(w), { rtol: 0, atol: 1e-9, label: 'w' }))
  }
  assert.ok(compared > 60)
  t.diagnostic(`worst error ${worst.toExponential(2)} over ${compared} points`)
})

it('is the freestream far away and masks the airfoil interior', () => {
  const a = alpha * Math.PI / 180
  const far = flowField(flow, { xMin: -100, xMax: 100, zMin: -100, zMax: 100, nx: 2, nz: 2 })
  assertClose(far.u, Array(4).fill(Math.cos(a)), { rtol: 0, atol: 2e-3, label: 'u' })
  assertClose(far.w, Array(4).fill(Math.sin(a)), { rtol: 0, atol: 2e-3, label: 'w' })
  const cut = flowField(flow, { xMin: 0.3, xMax: 0.5, zMin: -0.1, zMax: 0.14, nx: 2, nz: 3 })
  assert.deepEqual(Array.from(cut.mask), [0, 0, 1, 1, 0, 0])
})

it('puts the displacement line outside the airfoil and gives no flow data without convergence', () => {
  const mid = flow.x.length - 20 // upper surface
  assert.ok(flow.dispZ[mid] > flow.z[mid] && flow.dispZ[20] < flow.z[20])
  assert.equal(pts[1].converged, false)
  assert.equal(pts[1].flow, undefined)
})

it('keeps the point under the cursor when zooming and limits the view', () => {
  const v = viewAt(0.5, 0.9, 0.1, 0.25, 0.75)
  assertClose([v.xMin + 0.25 * (v.xMax - v.xMin), v.zMin + 0.75 * (v.zMax - v.zMin)], [0.9, 0.1], { rtol: 0, atol: 1e-12, label: 'point' })
  assertClose([v.xMax - v.xMin, v.zMin - v.zMax], [0.5, 0.25], { rtol: 0, atol: 1e-12, label: 'size' })
  assert.deepEqual(viewAt(2, 0.5, 0, 0.5, 0.5), HOME)
  const out = viewAt(100, 0.5, 0, 0.5, 0.5)
  assert.equal(out.xMax - out.xMin, 4)
  const far = viewAt(0.001, 50, -50, 0.5, 0.5)
  assertClose([far.xMin, far.xMax, far.zMin, far.zMax], [1.49, 1.51, -0.495, -0.505], { rtol: 0, atol: 1e-12, label: 'limits' })
})

it('uses typed color bounds and ignores empty or crossed ones', () => {
  const auto = { min: 0, max: 2 }
  assert.deepEqual(colorRange(auto, { min: '', max: '' }), auto)
  assert.deepEqual(colorRange(auto, { min: 0.5, max: '' }), { min: 0.5, max: 2 })
  assert.deepEqual(colorRange(auto, { min: 3, max: 5 }), { min: 3, max: 5 })
  assert.deepEqual(colorRange(auto, { min: 3, max: '' }), auto)
  assert.deepEqual(colorRange(auto, { min: 1, max: 1 }), auto)
  assert.deepEqual(colorRange(auto, { min: Number.NaN, max: 1 }), { min: 0, max: 1 })
})
