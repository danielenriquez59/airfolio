// Run: node --test tests/donateSeason.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDonateSeason } from '../utils/donateSeason.ts'

test('isDonateSeason: December 1 through January 10 inclusive', () => {
  const cases: [Date, boolean][] = [
    [new Date(2026, 10, 30), false],
    [new Date(2026, 11, 1), true],
    [new Date(2026, 11, 31), true],
    [new Date(2027, 0, 1), true],
    [new Date(2027, 0, 10, 23, 59), true],
    [new Date(2027, 0, 11), false],
  ]
  for (const [date, expected] of cases)
    assert.equal(isDonateSeason(date), expected, date.toString())
})
