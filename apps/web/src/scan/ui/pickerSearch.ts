// CATALOGUE SEARCH IN THE PICKER (owner ruling, field session 2026-12-05, O4).
//
// On 12-05 three energies landed "Needs your input" with the right card nowhere
// in the list (F17-F19: Grass, Water, Fighting), and the picker's only way out
// was "Discard and retake". The chip above the list drew a search icon beside
// the OCR read and was not an input. He asked for search; this is it: the same
// public catalogue search the header uses (`GET /api/search`, api.searchCards),
// inside the picker, its results picked exactly as a suggestion is picked.
//
// The pure half lives here (the mapping, the order, the query) so node tests it
// without lib/api; `usePickerSearch.ts` is the small effect that asks.

import type { ScanCandidate, SearchCard } from '../../lib/api'

/** Fewer characters than this ask nothing ("e" is half the catalogue). */
export const SEARCH_MIN_CHARS = 2
/** The pause after the last keystroke before the catalogue is asked. */
export const SEARCH_DEBOUNCE_MS = 250
/** At most this many results; the list is a picker, not the search page. */
export const SEARCH_LIMIT = 20

/**
 * A catalogue search hit, in the picker's shape.
 *
 * No distance, no confidence: the catalogue did not look at the capture, so
 * the row draws no percentage for it (AlternatesPopover) and a pick lands as a
 * reader's pick with no meter (`toPickedMatch`). `from: 'search'` is provenance.
 */
export function toSearchCandidate(c: SearchCard): ScanCandidate {
  return {
    cardId: c.cardId,
    name: c.name,
    number: c.number,
    setId: c.set.setId,
    setName: c.set.name,
    rarity: c.rarity,
    images: c.images,
    distance: null,
    confidence: null,
    from: 'search',
  }
}

/**
 * The results in the catalogue's order (newest set first), except that cards of
 * a set the capture was read as belonging to come first — the read is the one
 * thing the reader can check against the card in their hand. Stable.
 */
export function readSetFirst(results: readonly ScanCandidate[], readSetIds: ReadonlySet<string>): ScanCandidate[] {
  if (!readSetIds.size) return [...results]
  return [...results.filter((r) => readSetIds.has(r.setId)), ...results.filter((r) => !readSetIds.has(r.setId))]
}

/** The query string for one search: name or number, newest printings first. */
export function searchParams(query: string): URLSearchParams {
  return new URLSearchParams({ q: query.trim(), pageSize: String(SEARCH_LIMIT), sort: 'released', dir: 'desc' })
}
