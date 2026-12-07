import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { api, type SeriesDetailResponse, type SetSummary } from '../lib/api'
import { Content, Spinner, ErrorState, BackPill, ProgressBar } from '../components/ui'
import { SetSymbolTile } from '../components/SetSymbolTile'
import { SetLogo } from '../components/SetLogo'
import { UpcomingSetRow } from '../components/UpcomingSetRow'
import { fmtCalendarDate, setLevelLabel, setLevelFromCounts } from '../lib/format'
import { CARD_SEARCH_DEFAULTS } from './setSearch'
import { useLateEntrance } from '../lib/lateEntrance'
import { bundledSetLogo } from '../lib/releasedSetAssets'
import { errorMeta, usePageMeta, type PageMeta } from '../lib/seo'
import { errorState } from '../lib/siteMeta'

/**
 * This page's title and description. Counts SETS the way the heading does
 * (the Coming Soon row is not a set yet), and leaves the date out rather than
 * printing fmtCalendarDate's dash when the series has none.
 */
function seriesMeta(data: SeriesDetailResponse): PageMeta {
  const name = data.series.name
  const count = data.sets.filter((s) => !s.upcoming).length
  const first = fmtCalendarDate(data.series.firstReleaseOn)
  const sets = count === 1 ? 'The one set' : `All ${count} sets`
  const released = data.series.firstReleaseOn && first !== '—' ? `, first released ${first}` : ''
  return {
    title: `${name} Pokémon TCG sets`,
    description:
      count === 0
        ? `The ${name} series of the Pokémon TCG. No sets in it have been released yet.`
        : `${sets} in the ${name} series of the Pokémon TCG${released}, each with its release date and full card list.`,
  }
}

function SetRow({ set, seriesSlug }: { set: SetSummary; seriesSlug: string }) {
  // Absent for a logged-out visitor — the row then shows the set's own facts
  // (name, date, symbol) and no completion bar, rather than an empty 0/0 bar.
  const c = set.progress?.complete
  return (
    <Link
      to="/series/$series/$set"
      params={{ series: seriesSlug, set: set.setId }}
      search={CARD_SEARCH_DEFAULTS}
      className="flex items-stretch overflow-hidden rounded-lg border border-border-default bg-surface-tertiary hover:border-surface-quaternary"
      // Keyed on the SET ID, which is a catalog identifier and therefore stable
      // and unique on this page; the set NAME is attacker-influenceable text and
      // stays out of the selector, in the label where it belongs. Rows are left
      // at the default rank ("item"), so on a series with thirty sets the grid
      // container above survives the per-turn landmark budget even when the tail
      // of the rows does not.
      //
      // PRESSABLE, and reviewed as such — the second authorisation on top of
      // the landmark (`resolveClickTarget`, `character/host/uiTools.ts`):
      //   1. NO WRITE. The row is one `<Link>` with no `onClick`, no mutation
      //      and no request of its own. `CARD_SEARCH_DEFAULTS` is a static
      //      search-param object (`./setSearch`) — it seeds the destination
      //      page's filters and stores nothing.
      //   2. ALLOWLISTED. It resolves to `/series/<slug>/<setId>?…`, and
      //      `routeAllowed` strips the query before matching `/series`. Both
      //      segments are catalog identifiers, and `resolveClickTarget`
      //      re-checks origin and pathname at press time.
      //   3. NOT AUTH. Nothing in this subtree touches tokens, sign-out,
      //      billing, or a destructive control.
      //   4. GENUINE NAVIGATION — the last hop of "take me to that set", and
      //      the end of the addressable path: card TILES on the set page are
      //      virtualized and deliberately unreachable (PLAN E8.1(ii)).
      data-decke-set={set.setId}
      data-decke-landmark={`[data-decke-set="${set.setId}"]`}
      data-decke-clickable
      data-decke-label={`the ${set.name} set row`}
    >
      {/* The logo is a full-bleed SECTION of the row, not a window floating in
          it: it runs to the card's top, left and bottom edges, so its left
          corners take the card's own radius (via the parent's overflow-hidden)
          while the right edge stays square and reads as a divide. Its fill is a
          gradient of its own — the old surface-secondary was near enough to the
          page background that the panel read as a hole cut through the card. */}
      <div
        className="flex w-[132px] shrink-0 items-center justify-center border-r border-border-default p-[10px]"
        style={{
          background:
            'linear-gradient(135deg, var(--color-surface-quaternary), var(--color-surface-tertiary))',
        }}
      >
        {set.logoUrl || bundledSetLogo(set.setId) ? (
          <SetLogo
            setId={set.setId}
            logoUrl={set.logoUrl}
            imgClassName="max-h-[64px] max-w-[112px]"
            platedImgClassName="max-h-[54px] max-w-[96px]"
          />
        ) : (
          <span className="px-[6px] text-center text-[14px] text-text-muted">{set.name}</span>
        )}
      </div>
      <div className="min-w-0 flex-1 p-[14px]">
        {/* The set symbol shares the title's line, which is what frees the row
            below to run the full width of the card. */}
        <div className="flex items-start gap-[10px]">
          <div className="min-w-0 flex-1">
            {/* Two lines, then clamp. A single truncated line cut every subset
                name at the word that says WHICH subset it is — "Crown Zenith
                Galaria…", "Silver Tempest Traine…" (owner, 2026-11-27, 428px).
                The longest set name in the catalog (31 characters) fits in two
                lines at 390px; the clamp is only a backstop. */}
            <div className="font-display line-clamp-2 break-words text-[16px] font-semibold leading-[21px] text-text-primary">
              {set.name}
            </div>
            <div className="text-[14px] text-text-muted">{fmtCalendarDate(set.releasedOn)}</div>
          </div>
          <SetSymbolTile setId={set.setId} name={set.name} size={36} />
        </div>
        {/* The bar now takes all the slack instead of being capped at 120px, so
            it spans to the row's right edge. The labels still hold their size —
            they are the content, the bar absorbs the squeeze. */}
        {/* The two labels hold FIXED widths (sized for "LVL MAX" and
            "999/999", tabular figures): when they sized to their text, every
            row's bar was a different length — 8/30 drew a longer bar than
            98/141 — so bars could not be compared down the list. */}
        {c ? (
          <div className="mt-[10px] flex items-center gap-[8px]">
            <ProgressBar pct={c.pct} height={4} className="min-w-[40px] flex-1" />
            <span className="min-w-[60px] shrink-0 whitespace-nowrap text-right text-[14px] font-bold text-action-primary">
              {/* QUAL-05: read the server's already-correct level rather than
                  re-deriving one from the rounded display pct. */}
              LVL {setLevelLabel(c.setLevel ?? setLevelFromCounts(c.owned, c.total))}
            </span>
            <span className="min-w-[58px] shrink-0 whitespace-nowrap text-right text-[14px] tabular-nums text-text-muted">
              {c.owned}/{c.total}
            </span>
          </div>
        ) : (
          <div className="mt-[10px] text-[14px] text-text-muted">
            {set.cardCountTotal.toLocaleString()} cards
            {/* A promo set prints no "/N" total, so every card in it is past
                the (zero) printed count — "119 cards · 119 secret". Secret
                rares are only a thing where there is a printed set to exceed. */}
            {set.secretCount > 0 && set.printedCount > 0 ? ` · ${set.secretCount} secret` : ''}
          </div>
        )}
      </div>
    </Link>
  )
}

export function SeriesDetail() {
  const { series } = useParams({ from: '/series/$series' })
  // Issue #49: the wrapper entrance fires while this is still a spinner.
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['series', series],
    queryFn: ({ signal }) => api.seriesDetail(series, signal),
  })
  const enter = useLateEntrance(isLoading)

  usePageMeta(
    data
      ? seriesMeta(data)
      : error
        ? errorMeta(error, 'Series')
        : null,
  )

  return (
    <Content cap={1200}>
      <BackPill to="/series" label="All Series" />
      {isLoading && <Spinner label="Loading sets…" />}
      {error && <ErrorState {...errorState(error, 'Series', () => void refetch())} className={enter} />}
      {data && (
        <>
          <h1 className="mb-[2px] mt-[16px] text-[32px] font-bold leading-[40px] text-text-primary">
            {data.series.name}
          </h1>
          {/* Counts SETS, so the Coming Soon row is excluded — the series list
              at /series takes this number straight from the database, and a
              detail page reading one higher than the tile that led here looks
              like an off-by-one rather than an announcement. */}
          <p className="mb-[24px] text-[14px] text-text-muted">
            {data.sets.filter((s) => !s.upcoming).length} sets
          </p>
          {/* The set list is marked as a CONTAINER as well as its rows. A series
              page is the worst case for the landmark budget — Mega Evolution
              aside, several eras run past twenty sets — and without a container
              a truncated list leaves him with a handful of arbitrary rows and no
              way to say "the sets are over here". */}
          <div
            className={`grid gap-[20px] [grid-template-columns:repeat(auto-fill,minmax(min(420px,100%),1fr))] ${enter}`}
            data-decke-set-list
            data-decke-landmark="[data-decke-set-list]"
            data-decke-label="the list of sets in this series"
            data-decke-rank="container"
          >
            {data.sets.map((s) =>
              s.upcoming ? (
                <UpcomingSetRow key={s.setId} set={s} />
              ) : (
                <SetRow key={s.setId} set={s} seriesSlug={series} />
              ),
            )}
          </div>
        </>
      )}
    </Content>
  )
}
