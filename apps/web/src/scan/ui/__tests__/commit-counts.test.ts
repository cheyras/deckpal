// "Added N cards" counts cards, not lines (2026-12-05, WI-4b: F09, F29).
// The no-silent-primary half (WI-4a) is printing.ts soleDecidingPrinting,
// covered in add-waits.test.ts; commit.ts imports the live api and is not
// loaded here.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { commitCounts, foldCommitLines } from '../feed'

describe('the toast counts cards, not lines', () => {
  it('10 rows, three copies of one printing: 8 lines applied, 10 cards', () => {
    const lines = [1, 1, 1, 10, 11, 12, 13, 14, 15, 16].map((variantId) => ({ variantId, delta: 1 }))
    const items = foldCommitLines(lines)
    assert.equal(items.length, 8)
    assert.deepEqual(commitCounts(items, 8), { applied: 8, cards: 10, complete: true })
  })
  it('a row of quantity 3 counts 3', () => {
    assert.equal(commitCounts(foldCommitLines([{ variantId: 4, delta: 3 }]), 1).cards, 3)
  })
  it('fewer lines applied than sent: not complete (the toast says "some")', () => {
    assert.equal(commitCounts([{ delta: 1 }, { delta: 2 }], 1).complete, false)
  })
})
