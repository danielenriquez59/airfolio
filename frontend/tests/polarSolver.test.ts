// Run: node --test tests/polarSolver.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { solverRefusal } from '../composables/usePolarSolver.ts'

const c = { reynolds: 100, mach: 0, alphaStart: 0, alphaEnd: 9.9, alphaStep: 0.1, nCrit: 9 } // 100 angles

test('solverRefusal: NFoil stops at Mach 0.7 and 100 angles, NeuralFoil at 200 angles', () => {
  assert.equal(solverRefusal('mfoil', c), '')
  assert.match(solverRefusal('mfoil', { ...c, mach: 0.7 }), /Mach/)
  assert.match(solverRefusal('mfoil', { ...c, alphaEnd: 10 }), /101 angles; NFoil is limited to 100/)
  assert.equal(solverRefusal('neural', { ...c, mach: 0.7, alphaEnd: 19.9 }), '')
  assert.match(solverRefusal('neural', { ...c, alphaEnd: 20 }), /limited to 200/)
})
