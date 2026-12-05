// Run: node --import tsx --test src/scan/ui/__tests__/stripOverride.test.ts
//
// THE STRIP OVERRIDE'S GUARD (stripOverride.ts, owner ruling 2026-12-05): an
// override the frames voted for is kept only when the card its pair resolves to
// is the card the read name or the picture point at; otherwise the capture's own
// read is resolved, as it would have been.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ScanResolveResponse } from '../../../lib/api'
import type { OcrRead } from '../../ocr/pipeline'
import { combineStripReads, type StripFields } from '../../ocr/stripVote'
import { overrideConsistent, resolveVoted } from '../stripOverride'

const read = (over: Partial<OcrRead> = {}): OcrRead => ({ name: 'Energy Retrieval', number: null, denominator: null, setCode: null, pass: 'roi', ms: 900, ...over })
const strip = (number: string, denominator: string, setCode: string | null = null): StripFields => ({ number, denominator, setCode })
const card = (cardId: string, name: string) => ({
  cardId,
  name,
  number: cardId.split('-')[1]!,
  setId: cardId.split('-')[0]!,
  setName: 'Set',
  rarity: null,
  images: { low: '', high: '' },
  distance: null,
  confidence: null,
})
const sure = (cardId: string, name: string): ScanResolveResponse => ({ matched: true, confident: true, resolvedBy: 'name+number', matches: [card(cardId, name)] })
const unsure = (cardId: string, name: string): ScanResolveResponse => ({ matched: true, confident: false, resolvedBy: 'number+denominator', matches: [card(cardId, name)] })

// The capture read 028/086 off Energy Retrieval's strip; two later frames agree on 082/086.
const own = read({ number: '028', denominator: '086' })
const proposed = combineStripReads(own, [strip('082', '086', 'WHT'), strip('082', '086', 'WHT')])

/** A fake ladder: the card a read's number names, and the calls made. */
function ladder(byNumber: Record<string, ScanResolveResponse>) {
  const calls: (string | null)[] = []
  const resolve = async (r: OcrRead | null) => {
    calls.push(r?.number ?? null)
    return byNumber[r?.number ?? ''] ?? null
  }
  return { calls, resolve }
}

describe('overrideConsistent', () => {
  it('a readable name must be the resolved card\'s name', () => {
    assert.equal(overrideConsistent(sure('sv10.5w-082', 'Energy Retrieval'), read(), []), true)
    assert.equal(overrideConsistent(sure('sv10.5w-028', 'Tynamo'), read(), [{ cardId: 'sv10.5w-028' }]), false, 'the name vetoes even a picture candidate')
    assert.equal(overrideConsistent(sure('sv10.5w-075', 'Herdier'), read({ name: 'Herdier 90' }), []), true, 'the HP read with the name is not part of it')
  })

  it('with no readable name, the picture must hold the card', () => {
    assert.equal(overrideConsistent(sure('sv10.5w-082', 'Energy Retrieval'), read({ name: null }), [{ cardId: 'sv10.5w-082' }]), true)
    assert.equal(overrideConsistent(sure('sv10.5w-082', 'Energy Retrieval'), read({ name: 'Ab' }), [{ cardId: 'sv01-171' }]), false)
  })

  it('a ladder that is not sure of one card is never consistent', () => {
    assert.equal(overrideConsistent(unsure('sv10.5w-082', 'Energy Retrieval'), read(), []), false)
    assert.equal(overrideConsistent(null, read(), []), false)
  })
})

describe('resolveVoted', () => {
  it('keeps the override when the card it resolves to is the one the name names', async () => {
    const l = ladder({ '082': sure('sv10.5w-082', 'Energy Retrieval'), '028': sure('sv10.5w-028', 'Tynamo') })
    const out = await resolveVoted(proposed, l.resolve, (x) => x, [])
    assert.equal(out.read?.number, '082')
    assert.equal(out.read?.overridden, undefined, 'the kept read carries no fallback')
    assert.equal(out.result?.matches[0]?.cardId, 'sv10.5w-082')
    assert.deepEqual(l.calls, ['082'], 'one round trip')
  })

  it('goes back to the capture read when the override points at a different card', async () => {
    // The frames agreed on 082/086, which is Tynamo; the name says Energy Retrieval.
    const l = ladder({ '082': sure('sv10.5w-082', 'Tynamo'), '028': unsure('sv10.5w-028', 'Energy Retrieval') })
    const out = await resolveVoted(proposed, l.resolve, (x) => x, [{ cardId: 'sv10.5w-082' }])
    assert.equal(out.read?.number, '028')
    assert.equal(out.read?.stripVote?.rejected, 'inconsistent')
    assert.equal(out.read?.stripVote?.used, false)
    assert.equal(out.result?.confident, false, 'the row asks as it would have')
    assert.deepEqual(l.calls, ['082', '028'])
  })

  it('a tie or no majority proposes nothing, so the capture read is resolved once', async () => {
    const tie = combineStripReads(own, [strip('082', '086'), strip('082', '086'), strip('083', '086'), strip('083', '086')])
    const l = ladder({ '028': sure('sv10.5w-028', 'Energy Retrieval') })
    const out = await resolveVoted(tie, l.resolve, (x) => x, [])
    assert.equal(out.read?.number, '028')
    assert.deepEqual(l.calls, ['028'])
  })

  it('a read with no override is resolved once, as it is', async () => {
    const l = ladder({})
    const r = read()
    const out = await resolveVoted(r, l.resolve, (x) => x, [])
    assert.equal(out.read, r)
    assert.deepEqual(l.calls, [null])
  })
})
