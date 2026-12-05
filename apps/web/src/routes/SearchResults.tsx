import { useEffect, useMemo, useState } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { useSearch, useNavigate } from '@tanstack/react-router'
import { api, type CardRow, type SearchCard } from '../lib/api'
import { Content, Spinner, ErrorState } from '../components/ui'
import { CHIP_STRIP_BLEED, SortChipStrip } from '../components/FilterControls'
import { Icon } from '../components/Icon'
import { GridView } from '../components/GridView'
import { pageToRecover, type GlobalSearch, type GlobalSortKey } from './globalSearch'
import { isTypingPatch } from './searchParams'
import { useLateEntrance } from '../lib/lateEntrance'
import { usePageMeta } from '../lib/seo'

const PAGE_SIZE = 60

const SORTS: { key: GlobalSortKey; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'number', label: 'Number' },
  { key: 'rarity', label: 'Rarity' },
  { key: 'price', label: 'Price' },
  { key: 'released', label: 'Released' },
]

// The catalog search endpoint returns no collection state — ownership is filled
// in per-tile by CardTile's VariantCounters, which fetch ['card', cardId] for the
// rows actually on screen. These zeroes are structural padding to satisfy CardRow
// and are never rendered: GridView is called without `ownership`, so CardTile
// leaves `owned` undefined and reads quantities from its own query instead.
const NO_OWNERSHIP = {
  totalQuantity: 0,
  requiredCount: 0,
  ownedRequired: 0,
  have: false,
  need: false,
  dupe: false,
}

function toCardRow(c: SearchCard): CardRow {
  return {
    cardId: c.cardId,
    number: c.number,
    numberSort: c.number,
    name: c.name,
    category: c.category,
    rarity: c.rarity,
    artist: c.artist,
    variantCount: c.variantCount,
    images: c.images,
    price: c.price,
    ownership: NO_OWNERSHIP,
    // Results span every set, so each tile routes off its own series/set — the
    // same mechanism list pages use.
    seriesSlug: c.series.slug,
    setId: c.set.setId,
    setName: c.set.name,
  }
}

export function SearchResults() {
  const search = useSearch({ from: '/search' })
  const navigate = useNavigate({ from: '/search' })

  // Merged into the search AS IT IS when the navigation runs: the box's
  // debounced write lands up to 300ms late, and from the copy this render
  // captured it would undo a sort chosen meanwhile.
  const patch = (p: Partial<GlobalSearch>) => {
    const merge = (prev: GlobalSearch): GlobalSearch => {
      const next: GlobalSearch = { ...prev, ...p }
      if (p.q !== undefined || p.sort || p.dir) next.page = 1
      return next
    }
    navigate({ search: merge as never, resetScroll: false, replace: isTypingPatch(p) })
  }

  // Local input state so typing stays responsive; the URL is the source of
  // truth and is updated on a debounce. Re-syncs when the URL changes from
  // elsewhere (header search, back button).
  const [term, setTerm] = useState(search.q)
  useEffect(() => setTerm(search.q), [search.q])
  useEffect(() => {
    if (term === search.q) return
    const t = setTimeout(() => patch({ q: term }), 300)
    return () => clearTimeout(t)
  }, [term])

  const trimmed = search.q.trim()
  // Never indexed: a results page per query is an endless set of near-copies
  // of the set and card pages, which are the pages worth finding.
  usePageMeta({
    title: trimmed ? `Search results for “${trimmed}”` : 'Search',
    description: 'Search every Pokémon TCG card by name or number.',
    noindex: true,
  })
  const { data, isLoading, error, isFetching, isPlaceholderData } = useQuery({
    queryKey: ['globalSearch', trimmed, search.sort, search.dir, search.page],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({
        q: trimmed,
        sort: search.sort,
        dir: search.dir,
        page: String(search.page),
        pageSize: String(PAGE_SIZE),
      })
      return api.searchCards(p, signal)
    },
    enabled: trimmed.length > 0,
    placeholderData: keepPreviousData,
  })

  // Issue #49: the wrapper entrance fires while this is still a spinner.
  const enter = useLateEntrance(isLoading && !data)

  const cards = useMemo(() => (data?.cards ?? []).map(toCardRow), [data])
  const total = data?.pagination.total ?? 0
  const pageCount = data?.pagination.pageCount ?? 0

  // A `?page=` past the end of the results (an old link, a hand-typed number)
  // comes back empty, and used to read "No cards match" for a query with
  // hundreds. Send it to a page that exists instead, replacing the history
  // entry so Back does not land on the empty page again. Placeholder rows are
  // the PREVIOUS page's and say nothing about this one.
  const recoverTo = data && !isPlaceholderData ? pageToRecover(search.page, data.cards.length, pageCount) : null
  useEffect(() => {
    if (recoverTo === null) return
    navigate({ search: { ...search, page: recoverTo } as never, replace: true, resetScroll: false })
  }, [recoverTo])

  return (
    <Content cap={1165}>
      <h1 className="mb-[16px] text-[24px] font-bold text-text-primary">Search</h1>

      {/* There is no filter RAIL on this page — SPEC §9.1's table names one, but
          this route has never had a rail: it has a search field and, once you
          have typed something, a strip of sort chips. Marking those two as one
          region is the honest version of that table row; inventing a sidebar to
          match the spec would be the other kind of fix. The wrapper is a plain
          block div around two already-block-level children, so it changes no
          layout — verified at 1440px and 390px. */}
      <div
        data-decke-search-filters
        data-decke-landmark="[data-decke-search-filters]"
        data-decke-label="the search box and sort controls"
        data-decke-rank="container"
      >
        <label className="relative flex h-[48px] w-full items-center">
          <span className="pointer-events-none absolute left-[14px] text-icon-default">
            <Icon name="search" size={20} />
          </span>
          {/* Focus the box only when there is nothing in it yet. Arriving with
              a query (the header search, a shared link, Back) means the
              results are what you came for — and on a phone an autofocused
              field raises the keyboard straight over them. */}
          <input
            autoFocus={!search.q.trim()}
            type="search"
            enterKeyHint="search"
            aria-label="Search cards"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Search every card by name or number…"
            className="h-[48px] w-full rounded-lg border border-border-default bg-surface-primary pl-[44px] pr-[12px] text-[16px] text-text-primary placeholder:text-text-muted"
          />
        </label>

        {trimmed.length > 0 && (
          <SortChipStrip
            items={SORTS}
            activeKey={search.sort}
            activeDir={search.dir}
            onSort={(key, dir) => patch({ sort: key as GlobalSortKey, dir })}
            className={`mt-[16px] ${CHIP_STRIP_BLEED}`}
          />
        )}
      </div>

      {trimmed.length === 0 ? (
        <div className="py-[60px] text-center text-[14px] text-text-muted">
          Type a card name or number to search the whole catalog.
        </div>
      ) : (
        <>
          {isLoading && !data && <Spinner label="Searching…" />}
          {error && <ErrorState message={(error as Error).message} className={enter} />}

          {data && recoverTo === null && (
            <>
              <div className="mt-[20px] text-[14px] text-text-muted">
                {total === 0
                  ? `No cards match “${trimmed}”.`
                  : `${total.toLocaleString()} card${total === 1 ? '' : 's'} match “${trimmed}”`}
              </div>

              {cards.length > 0 && (
                <div
                  className={`mt-[24px] ${enter}`}
                  style={{ opacity: isFetching ? 0.6 : 1 }}
                  data-decke-results-grid
                  data-decke-landmark="[data-decke-results-grid]"
                  data-decke-label="the search results grid"
                  data-decke-rank="container"
                >
                  <GridView cards={cards} seriesSlug="" setId="" showSet />
                </div>
              )}

              {pageCount > 1 && (
                <div className="mt-[24px] flex items-center justify-center gap-[12px]">
                  <button
                    disabled={search.page <= 1}
                    onClick={() => navigate({ search: { ...search, page: search.page - 1 } as never })}
                    className="h-[44px] rounded-lg bg-surface-tertiary px-[16px] text-[14px] font-bold text-text-muted disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="text-[14px] text-text-muted">
                    Page {search.page} of {pageCount}
                  </span>
                  <button
                    disabled={search.page >= pageCount}
                    onClick={() => navigate({ search: { ...search, page: search.page + 1 } as never })}
                    className="h-[44px] rounded-lg bg-surface-tertiary px-[16px] text-[14px] font-bold text-text-muted disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </Content>
  )
}
