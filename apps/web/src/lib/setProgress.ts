// What the set header says when the API's progress block has no denominator.
//
// A progress row only exists once you have logged a card in the set, and the
// API used to report the missing row as `total: 0` — "0 / 0 Collected" over a
// 102-card set, on every set of a new account. The API now counts the catalog
// instead (apps/api/src/routes/sets.ts); this is the page's own guard, so a
// zero total from any source is never printed as a fraction.

import type { Progress } from './api'

/**
 * Fill in the one denominator the page already knows: the Standard-set goal is
 * a card fraction, and the set header carries the card count. Master and
 * Grandmaster are (card, variant) pair counts only the server can give.
 */
export function withCatalogTotal(progress: Progress, cardCountTotal: number): Progress {
  if (progress.complete.total > 0 || !(cardCountTotal > 0)) return progress
  return { ...progress, complete: { ...progress.complete, total: cardCountTotal } }
}

/** "12 / 102", or just "0" when there is no total to be a fraction of. */
export function collectedCount(owned: number, total: number): { owned: string; of: string | null } {
  return { owned: String(owned), of: total > 0 ? String(total) : null }
}
