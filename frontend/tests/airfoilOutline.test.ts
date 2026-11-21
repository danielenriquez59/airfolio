// Run: node --test tests/airfoilOutline.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { outlinePath } from '../utils/airfoilOutline.ts'

test('outlinePath: flips y, rounds, closes on request and skips undrawable input', () => {
  const pts = [{ x: 1, y: 0 }, { x: 0, y: 0.0612345678 }, { x: 0.5, y: -0.03 }]
  assert.equal(outlinePath(pts), 'M1 0L0 -0.06123L0.5 0.03')
  assert.equal(outlinePath(pts, true), 'M1 0L0 -0.06123L0.5 0.03Z')
  assert.equal(outlinePath([]), '')
  assert.equal(outlinePath([{ x: 0, y: 0 }]), '')
  assert.equal(outlinePath([{ x: 0, y: 0 }, { x: NaN, y: 0 }]), '')
})
