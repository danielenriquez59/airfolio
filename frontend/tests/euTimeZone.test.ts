// Run: node --test tests/euTimeZone.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isEuTimeZone } from '../utils/euTimeZone.ts'

test('isEuTimeZone: European zones need consent', () => {
  for (const tz of ['Europe/Berlin', 'Europe/London', 'Atlantic/Canary', 'Asia/Nicosia'])
    assert.equal(isEuTimeZone(tz), true, tz)
})

test('isEuTimeZone: other zones and an empty zone do not', () => {
  for (const tz of ['America/New_York', 'Asia/Tokyo', 'Atlantic/Bermuda', ''])
    assert.equal(isEuTimeZone(tz), false, tz)
})
