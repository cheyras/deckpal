// 2026-12-05 review correctness (WI-4): Add waits for every printing, the
// stale "Same card again" pill, the chip's short form.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { commitGate, feedTotals, needsPrinting, printingsToPick, repeatedShort } from '../feed'
import { decidingPrintings, printingState, SPECIAL_PRINTINGS_FORCE_A_PICK, soleDecidingPrinting } from '../printing'
import { initialStatus, nextStatus, seenIn, type StatusFacts } from '../statusLine'
import type { FeedEntry } from '../types'

const NORMAL = { variantId: 1, tier: 'standard' }
const REVERSE = { variantId: 2, tier: 'standard' }
const STAMP = { variantId: 3, tier: 'special' }
const COSMOS_STAMP = { variantId: 4, tier: 'special' }

describe('which printings decide a pick (SPECIAL_PRINTINGS_FORCE_A_PICK)', () => {
  it('defaults to false: specials do not force a pick', () => assert.equal(SPECIAL_PRINTINGS_FORCE_A_PICK, false))
  it('Normal + Reverse (an energy): the reader picks', () => {
    assert.equal(printingState({ detectingPrinting: false, variants: [NORMAL, REVERSE, STAMP, COSMOS_STAMP], printingPicked: false }), 'needs-pick')
    assert.equal(soleDecidingPrinting([NORMAL, REVERSE, STAMP]), null)
  })
  it('one standard + stamps: lands on the standard one', () => {
    assert.equal(printingState({ detectingPrinting: false, variants: [NORMAL, STAMP, COSMOS_STAMP], printingPicked: false }), 'resolved')
    assert.equal(soleDecidingPrinting([STAMP, NORMAL, COSMOS_STAMP])?.variantId, 1)
  })
  it('only specials: they all count', () => {
    assert.deepEqual(decidingPrintings([STAMP, COSMOS_STAMP]).map((v) => v.variantId), [3, 4])
    assert.equal(soleDecidingPrinting([STAMP])?.variantId, 3)
  })
  it('unknown tiers count as they are (old rows)', () => {
    assert.equal(soleDecidingPrinting([{ variantId: 9 }])?.variantId, 9)
    assert.equal(printingState({ detectingPrinting: false, variants: [{ variantId: 8 }, { variantId: 9 }], printingPicked: false }), 'needs-pick')
  })
})

describe('commitGate: three outcomes', () => {
  const named = (id: string, over: Partial<{ variants: typeof NORMAL[]; printingPicked: boolean; variantId: number | null }> = {}) => ({
    id,
    cardId: `c-${id}`,
    variants: [NORMAL, REVERSE],
    printingPicked: false,
    variantId: null as number | null,
    ...over,
  })
  it('a named row with two standard printings and no pick blocks Add and points at itself', () => {
    const rows = [named('a', { printingPicked: true, variantId: 2 }), named('b'), named('c')]
    const g = commitGate(rows, false)
    assert.equal(g.proceed, false)
    assert.equal(g.pickPrintings, 2)
    assert.equal(g.firstRowId, 'b')
    assert.deepEqual(printingsToPick(rows).map((r) => r.id), ['b', 'c'])
  })
  it('acknowledging unresolved scans does not skip a printing pick', () => {
    assert.equal(commitGate([named('b'), { id: 'x', cardId: null }], true).proceed, false)
  })
  it('every printing picked: Add proceeds as before', () => {
    assert.deepEqual(commitGate([named('a', { printingPicked: true, variantId: 1 })], false), { proceed: true, unresolved: 0, prompt: null })
  })
  it('a sole printing needs no pick', () => {
    assert.equal(needsPrinting(named('a', { variants: [NORMAL, STAMP] })), false)
  })
  it('an open "which printing?" row always needs one', () => {
    assert.equal(needsPrinting({ cardId: null, open: { kind: 'energy-type', label: 'Lightning Energy' } }), true)
  })
  // 2026-12-06: the owner's batch where two rows the printed-number ladder
  // corrected never loaded their printings, showed no picker, passed this gate,
  // and were then refused at commit as "needs a printing".
  it('a named row whose printings have not loaded waits (loading or failed)', () => {
    assert.equal(needsPrinting(named('a', { variants: [] })), true)
    assert.equal(needsPrinting({ ...named('a', { variants: [] }), printingsLoad: 'failed' as const }), true)
    assert.equal(commitGate([named('a', { variants: [] })], false).pickPrintings, 1)
  })
  it('a card the catalog has no printings for does not block Add forever', () => {
    assert.equal(needsPrinting({ ...named('a', { variants: [] }), printingsLoad: 'empty' as const }), false)
  })
  it('unnamed rows are not printing picks (they are the "commit without them?" question)', () => {
    assert.equal(needsPrinting({ cardId: null }), false)
    assert.equal(commitGate([{ cardId: null }], false).prompt, '1 scan unresolved — commit without them?')
  })
})

describe('the status clock restarted on the camera replays nothing (O1)', () => {
  it('a same-card fact from before the restart is not shown again', () => {
    const facts: StatusFacts = {
      now: 0,
      capture: { seq: 14, at: 0 },
      landed: { seq: 14, text: 'Got it — Lightning Energy' },
      same: { seq: 3 },
      notice: null,
      watching: false,
      watchingName: null,
      steady: false,
      aim: null,
      unresolved: 0,
    } as unknown as StatusFacts
    let line = initialStatus(1000, seenIn(facts))
    const shown = new Set<string>()
    for (let t = 1000; t <= 11_000; t += 125) {
      line = nextStatus(line, { ...facts, now: t })
      shown.add(line.shown.key)
    }
    assert.ok(!shown.has('same'), `shown: ${[...shown].join(', ')}`)
    assert.ok(!shown.has('captured'), `shown: ${[...shown].join(', ')}`)
    // Without `seen`, the old behaviour: the same pill replays.
    let old = initialStatus(1000)
    const oldShown = new Set<string>()
    for (let t = 1000; t <= 11_000; t += 125) {
      old = nextStatus(old, { ...facts, now: t })
      oldShown.add(old.shown.key)
    }
    assert.ok(oldShown.has('same'), 'the fixture reproduces O1 without the fix')
  })
})

describe('the count chip short form (O7)', () => {
  it('"N repeated"', () => {
    const row = (id: string, cardId: string, name: string) => ({ id, cardId, name, quantity: 1 }) as unknown as FeedEntry
    const t = feedTotals([row('a', 'x', 'Lightning Energy'), row('b', 'x', 'Lightning Energy'), row('c', 'y', 'Cacnea')])
    assert.equal(repeatedShort(t), '1 repeated')
    assert.equal(repeatedShort(feedTotals([row('a', 'x', 'A')])), null)
  })
})
