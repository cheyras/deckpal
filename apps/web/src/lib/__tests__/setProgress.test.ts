// Run: pnpm --filter deckpal-web test:insights
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectedCount, withCatalogTotal } from '../setProgress'
import type { Progress } from '../api'

const g = (owned: number, total: number) => ({ owned, total, pct: 0, totalQuantity: 0 })
const untouched: Progress = { complete: { ...g(0, 0), setLevel: 0 }, master: g(0, 0), grandmaster: g(0, 0) }

test('an untouched set takes its Standard-set total from the card count', () => {
  const p = withCatalogTotal(untouched, 102)
  assert.equal(p.complete.total, 102)
  assert.equal(p.complete.owned, 0)
  assert.equal(p.complete.setLevel, 0)
  // Pair counts are the server's to give; they are left alone.
  assert.equal(p.master.total, 0)
  assert.equal(p.grandmaster.total, 0)
})

test('a real total is never overridden, and an unknown card count changes nothing', () => {
  const real: Progress = { ...untouched, complete: { ...g(51, 100), setLevel: 3 } }
  assert.equal(withCatalogTotal(real, 102), real)
  assert.equal(withCatalogTotal(untouched, 0), untouched)
})

test('collectedCount: a fraction only when there is a total', () => {
  assert.deepEqual(collectedCount(12, 102), { owned: '12', of: '102' })
  assert.deepEqual(collectedCount(0, 0), { owned: '0', of: null })
})
