// The picker's catalogue search (pickerSearch.ts, WI-9 / O4): a search hit in
// the picker's shape, the order (read set first), and the query it sends. The
// typing, the debounce, the aborts and the pick are proved in the browser
// (tests/browser/scanPickerSearch.mts).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { SearchCard } from '../../../lib/api'
import { toPickedMatch } from '../identity'
import { readSetFirst, searchParams, SEARCH_LIMIT, toSearchCandidate } from '../pickerSearch'

const card = (cardId: string, setId: string, setName: string, number: string): SearchCard => ({
  cardId,
  number,
  name: 'Grass Energy',
  category: 'Energy',
  rarity: 'Common',
  artist: null,
  set: { setId, name: setName },
  series: { slug: 'me', name: 'Mega Evolution' },
  variantCount: 2,
  images: { low: `/img/${cardId}/low.webp`, high: `/img/${cardId}/high.webp` },
  price: null,
})

describe('picker search — a catalogue hit as a candidate', () => {
  it('maps to the picker’s shape with no measurement and search provenance', () => {
    const c = toSearchCandidate(card('mee-001', 'mee', 'Mega Evolution Energy', '001'))
    assert.deepEqual(c, {
      cardId: 'mee-001',
      name: 'Grass Energy',
      number: '001',
      setId: 'mee',
      setName: 'Mega Evolution Energy',
      rarity: 'Common',
      images: { low: '/img/mee-001/low.webp', high: '/img/mee-001/high.webp' },
      distance: null,
      confidence: null,
      from: 'search',
    })
  })

  it('a picked hit lands as a reader’s pick: no phash opinion, so the row draws provenance, not a meter', () => {
    const m = toPickedMatch(toSearchCandidate(card('mee-001', 'mee', 'Mega Evolution Energy', '001')))
    assert.equal(m.cardId, 'mee-001')
    assert.equal(m.distance, -1)
    assert.equal(m.confidence, 0)
    assert.equal(m.setId, 'mee')
  })
})

describe('picker search — order and query', () => {
  it('cards of the read set lead, otherwise the catalogue’s order is kept', () => {
    const hits = [
      card('sve-001', 'sve', 'Scarlet & Violet Energy', '001'),
      card('mee-001', 'mee', 'Mega Evolution Energy', '001'),
      card('swsh-g', 'swshe', 'SWSH Energy', 'G'),
      card('mee-009', 'mee', 'Mega Evolution Energy', '009'),
    ].map(toSearchCandidate)
    assert.deepEqual(readSetFirst(hits, new Set(['mee'])).map((c) => c.cardId), ['mee-001', 'mee-009', 'sve-001', 'swsh-g'])
    assert.deepEqual(readSetFirst(hits, new Set()).map((c) => c.cardId), ['sve-001', 'mee-001', 'swsh-g', 'mee-009'])
  })

  it('asks by name or number, newest printings first, at most SEARCH_LIMIT', () => {
    const p = searchParams('  grass energy ')
    assert.equal(p.get('q'), 'grass energy')
    assert.equal(p.get('pageSize'), String(SEARCH_LIMIT))
    assert.equal(p.get('sort'), 'released')
    assert.equal(p.get('dir'), 'desc')
    assert.equal(SEARCH_LIMIT, 20)
  })
})
