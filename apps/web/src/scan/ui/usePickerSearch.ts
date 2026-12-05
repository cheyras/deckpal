// The picker's catalogue search as an effect (pickerSearch.ts has the rules).
import { useEffect, useState } from 'react'
// lib/api is loaded when a search is asked, not with the picker: the row
// components that draw the picker are imported by node tests, where lib/api
// (and the Supabase client under it) cannot load (as captureMigration.ts does).
import type { ScanCandidate } from '../../lib/api'
import { readSetFirst, SEARCH_DEBOUNCE_MS, SEARCH_LIMIT, SEARCH_MIN_CHARS, searchParams, toSearchCandidate } from './pickerSearch'

export type PickerSearchState =
  | { status: 'idle' }
  | { status: 'loading'; query: string }
  | { status: 'done'; query: string; results: ScanCandidate[] }
  | { status: 'error'; query: string }

/**
 * Ask the catalogue for `query`, SEARCH_DEBOUNCE_MS after it stops changing.
 * Each new query aborts the one before, so only the last query's results ever
 * render. Under SEARCH_MIN_CHARS nothing is asked and the state is idle — the
 * picker shows its own candidates.
 */
export function usePickerSearch(query: string, readSetIds: ReadonlySet<string>): PickerSearchState {
  const q = query.trim()
  const [state, setState] = useState<PickerSearchState>({ status: 'idle' })
  // The set ids as a key, so a new Set with the same ids does not re-ask.
  const readKey = [...readSetIds].sort().join(',')
  useEffect(() => {
    if (q.length < SEARCH_MIN_CHARS) {
      setState({ status: 'idle' })
      return
    }
    setState({ status: 'loading', query: q })
    const ctl = new AbortController()
    const timer = window.setTimeout(() => {
      import('../../lib/api')
        .then(({ api }) => api.searchCards(searchParams(q), ctl.signal))
        .then((res) => {
          if (ctl.signal.aborted) return
          const ids = new Set(readKey ? readKey.split(',') : [])
          setState({ status: 'done', query: q, results: readSetFirst(res.cards.slice(0, SEARCH_LIMIT).map(toSearchCandidate), ids) })
        })
        .catch(() => {
          if (!ctl.signal.aborted) setState({ status: 'error', query: q })
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      ctl.abort()
    }
  }, [q, readKey])
  return state
}
