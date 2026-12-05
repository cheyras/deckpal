// Shared plumbing for the typed URL-search-param modules (setSearch, listSearch,
// globalSearch, deckSearch). Only the parts that were copy-pasted verbatim live
// here: the one `pick` validator and the unions the set and list pages share.
// Each page keeps its own sort-key union and defaults — those genuinely differ.

export type SortDir = 'asc' | 'desc'
export type ViewMode = 'grid' | 'table' | 'binder'
export type Ownership = 'all' | 'have' | 'need' | 'dupes'

export function pick<T extends string>(v: unknown, allowed: T[], dflt: T): T {
  return typeof v === 'string' && (allowed as string[]).includes(v) ? (v as T) : dflt
}

// A free-text param (`q`, `card`). The router's default parser JSON-parses each
// value, so links the app builds itself arrive as strings (it writes
// `?q=%22151%22`) but a link typed by hand, pasted from elsewhere or written by
// Deck-E in chat arrives as whatever JSON made of it: `?q=151` is the NUMBER
// 151 and `?q=true` a boolean. Those were text when they were typed, so they
// are read back as text rather than dropped — "151" is a set, and "4" is Base
// Set Charizard's whole card number. Objects, arrays and null were never a
// search and still fall back.
export function text(v: unknown, dflt: string): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : dflt
  if (typeof v === 'boolean') return String(v)
  return dflt
}
