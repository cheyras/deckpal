// Typed search params for the Pokédex index. Generation, ownership filter and
// search box live in the URL like the set, list and search pages' state does
// (setSearch.ts): they used to be component state, so opening a species and
// pressing Back remounted the page on "All / no search" and threw away the
// filter you had just browsed from. Defaults are stripped, so a plain /pokedex
// stays a plain /pokedex.

import { pick, text } from './searchParams'

export type DexOwn = 'all' | 'captured' | 'uncaptured'

export interface DexSearch {
  // 0 = the National Dex (every generation).
  gen: number
  own: DexOwn
  q: string
}

export const DEX_SEARCH_DEFAULTS: DexSearch = { gen: 0, own: 'all', q: '' }

/** Generations the page offers a pill for; 0 is "All". */
export const DEX_GENS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const

const OWNS: DexOwn[] = ['all', 'captured', 'uncaptured']

export function validateDexSearch(raw: Record<string, unknown>): DexSearch {
  // The router hands `?gen=7` over as the number 7; a quoted "7" is read too.
  const gen = typeof raw.gen === 'string' && raw.gen.trim() !== '' ? Number(raw.gen) : raw.gen
  return {
    gen: (DEX_GENS as readonly unknown[]).includes(gen) ? (gen as number) : DEX_SEARCH_DEFAULTS.gen,
    own: pick(raw.own, OWNS, DEX_SEARCH_DEFAULTS.own),
    q: text(raw.q, DEX_SEARCH_DEFAULTS.q),
  }
}

// The species page's back pill is a LINK to /pokedex, not history.back(), and
// in the installed app it is the only Back there is. A plain link would land on
// the unfiltered dex, so the index leaves its current filters here and the pill
// carries them. In-memory on purpose: it describes this visit, and a fresh load
// of a species page (a shared link, a search result) has no dex to go back to.
let lastSearch: DexSearch = DEX_SEARCH_DEFAULTS

export function rememberDexSearch(s: DexSearch): void {
  lastSearch = { gen: s.gen, own: s.own, q: s.q }
}

export function lastDexSearch(): DexSearch {
  return lastSearch
}
