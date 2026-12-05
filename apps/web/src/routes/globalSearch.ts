// Typed search params for the global (cross-set) search page. Mirrors the
// conventions in setSearch.ts: state lives in the URL, defaults are stripped so
// the canonical URL only carries deviations.

import { pick, text } from './searchParams'

export type GlobalSortKey = 'name' | 'number' | 'price' | 'rarity' | 'released'
type GlobalSortDir = 'asc' | 'desc'

export interface GlobalSearch {
  q: string
  sort: GlobalSortKey
  dir: GlobalSortDir
  page: number
}

export const GLOBAL_SEARCH_DEFAULTS: GlobalSearch = {
  q: '',
  sort: 'name',
  dir: 'asc',
  page: 1,
}

// Must stay a subset of the API's SORT_COLUMNS (apps/api/src/routes/search.ts).
const SORTS: GlobalSortKey[] = ['name', 'number', 'price', 'rarity', 'released']
const DIRS: GlobalSortDir[] = ['asc', 'desc']

export function validateGlobalSearch(raw: Record<string, unknown>): GlobalSearch {
  const pageNum = Number(raw.page)
  return {
    q: text(raw.q, GLOBAL_SEARCH_DEFAULTS.q),
    sort: pick(raw.sort, SORTS, GLOBAL_SEARCH_DEFAULTS.sort),
    dir: pick(raw.dir, DIRS, GLOBAL_SEARCH_DEFAULTS.dir),
    page: Number.isInteger(pageNum) && pageNum > 0 ? pageNum : 1,
  }
}

/**
 * Where a results page that came back EMPTY should be sent instead, or null
 * when it is fine where it is.
 *
 * `?page=` outlives the results it was written for: a link shared last month, a
 * page reached with Back after the query narrowed, a number typed by hand. Page
 * 1 with no rows is the honest "nothing matches"; any later page with no rows is
 * only past the end, and saying "No cards match" there is false. It goes to the
 * last page when the API says how many there are, else back to the first.
 */
export function pageToRecover(page: number, rowsOnPage: number, pageCount: number): number | null {
  if (page <= 1 || rowsOnPage > 0) return null
  return pageCount >= 1 && pageCount < page ? pageCount : 1
}
