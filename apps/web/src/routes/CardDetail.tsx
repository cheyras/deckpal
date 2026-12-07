import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { api, type CardDetailResponse, type ValueRange, type Variant } from '../lib/api'
import { catalogPath, errorMeta, usePageMeta, type PageMeta } from '../lib/seo'
import { errorState } from '../lib/siteMeta'
import { Content, Spinner, ErrorState, BackPill, Tabs } from '../components/ui'
import { SetSymbolTile } from '../components/SetSymbolTile'
import { CardImage } from '../components/CardImage'
import { Icon } from '../components/Icon'
import { EnergyIcon } from '../components/EnergyIcon'
import { RarityMark } from '../components/RarityMark'
import { fmtPrice, fmtCalendarDate, fmtNumber, fmtPrintedTotal, fmtRelative, fmtMoney } from '../lib/format'
import { useOnline } from '../lib/useOnline'
import { useOwnedCounts } from '../lib/collectionWrites'
import { useCurrentPathAsNext } from '../lib/landingRoute'
import { CARD_SEARCH_DEFAULTS } from './setSearch'
import { variantMeta, seriesColors } from '../lib/variantStyle'

import { ValueChart } from '../components/ValueChart'
import { rangeWindow } from '../lib/insightsCaption'
import { bucketDayLabel, bucketRangeLabel, chartPoints, grainCaption } from '../lib/priceGrain'
import { Sheet, SheetBar } from '../components/ui/Sheet'
import { useLateEntrance } from '../lib/lateEntrance'
import { CARD_ASPECT_RATIO_CSS, CARD_RADIUS_CSS } from '../lib/cardGeometry'

function QtyStepper({
  v,
  color,
  fill,
  quantity,
  onAdjust,
}: {
  v: Variant
  /** Solid accent — the idle "+" glyph colour. */
  color: string
  /** Gradient for the owned/filled state. */
  fill: string
  quantity: number
  onAdjust: (variantId: number, newQty: number) => void
}) {
  const owned = quantity > 0
  // Collection writes are network-only (hard rule — no offline write queue). When
  // offline, disable the steppers with a clear reason rather than letting a tap fail.
  // Online they stay live while a write is saving: a second tap is queued behind
  // it (lib/collectionWrites), not refused.
  const online = useOnline()
  const offlineTitle = online ? undefined : 'Offline — reconnect to change your collection'
  return (
    <div className="flex items-center gap-[8px]" title={offlineTitle}>
      <button
        onClick={() => onAdjust(v.variantId, quantity - 1)}
        disabled={!online || quantity <= 0}
        aria-label={`Remove one ${v.displayName}`}
        className="flex h-[36px] w-[36px] items-center justify-center rounded-lg bg-surface-tertiary text-icon-default enabled:hover:bg-action-default-hover disabled:text-icon-disabled"
      >
        <Icon name="minus" size={16} />
      </button>
      <span
        className={`w-[20px] text-center text-[16px] font-bold ${owned ? 'text-text-primary' : 'text-text-muted'}`}
      >
        {quantity}
      </span>
      <button
        onClick={() => onAdjust(v.variantId, quantity + 1)}
        disabled={!online}
        aria-label={`Add one ${v.displayName}`}
        className="flex h-[36px] w-[36px] items-center justify-center rounded-lg enabled:hover:opacity-90 disabled:opacity-50"
        style={{
          background: owned ? fill : 'var(--color-surface-tertiary)',
          // The variant fills are all light now (white, cyan-400, rose-400), so a
          // white glyph on them measures as low as 1.8:1. Dark on the fill is ~10:1.
          color: owned ? 'var(--color-surface-primary)' : color,
        }}
      >
        <Icon name="plus" size={16} />
      </button>
    </div>
  )
}

// Shared column template for the variant table header + every row, so the three
// columns (Variant · Market Price · Quantity) line up on one grid at any width
// instead of two independent flex layouts drifting apart. Fixed price/qty tracks
// keep the header labels sitting directly above their data; the variant track
// (minmax(0,1fr)) absorbs the rest and its min-w-0 lets long names/URLs wrap
// rather than blow the column out of bounds.
// The fixed tracks shrink below the `gap` breakpoint (567px). At 320px the
// 84px+108px pair plus gaps left the minmax(0,1fr) variant track just 20px
// wide, so "Found in Booster Packs" wrapped down 9 lines, two characters at a
// time. Narrower price/qty tracks there give the name column ~84px, which
// wraps on word boundaries like prose instead of shattering.
// Mobile (<567px): 2-column grid — name+stepper share row 1, price spans row 2.
// gap+ (≥567px): 3-column grid matching the original layout.
// nav+ (≥1068px): wider column gaps only.
const VARIANT_GRID =
  'grid grid-cols-[minmax(0,1fr)_auto] gap-x-[8px] gap:grid-cols-[minmax(0,1fr)_84px_108px] gap:gap-x-[12px] nav:gap-x-[16px]'

// ── The tabbed panel ────────────────────────────────────────────────────────
// Card | Price | TCG and the content they switch are ONE object: a panel whose
// top edge is the tab strip. It used to be a strip floating over a column of
// separate boxes — tabs, then a pair of low-contrast "Variant … Qty" labels
// hanging in the gap, then each variant in its own card — which read as three
// things that happened to be stacked (owner review, 2026-11-27).
//
// The pattern is the tabbed card (Material's tabs-in-a-card; Bootstrap's
// `card-header-tabs`; GitHub's Write | Preview box): the strip is the panel's
// header, its rule is the panel's own divider, and every tab's content lives
// in the panel body. Inside it, lists are an inset grouped list (iOS): one
// surface, rows parted by hairlines, the column header as the list's first row
// rather than a caption above it.
//
// Every section of the body uses the same inset, so the header labels, the
// rows and the dividers line up on one edge whichever tab is open.
// 16px at every width: on desktop the detail column is only ~444px, and a
// wider inset squeezed the variant column until "Found in Booster Packs"
// wrapped — the old per-row cards had a 16px inset too.
const PANEL_X = 'px-[16px]'
// The hairline between rows and sections. divider-subtle is stone-700 — on the
// panel's stone-800 it reads as a rule, not as a gap. Two utilities because
// `divide-y` colours its children's borders from `divide-*`, never `border-*`;
// without the pair a list's hairlines fall back to currentColor (white).
const PANEL_RULE = 'border-divider-subtle'
const PANEL_ROWS = 'divide-y divide-divider-subtle'

function VariantRow({
  v,
  onAdjust,
}: {
  v: Variant
  onAdjust: (variantId: number, newQty: number) => void
}) {
  const meta = variantMeta(v)
  const price = v.prices.find((p) => p.currency === 'USD') ?? v.prices[0] ?? null
  // UXC-06: reactive, not a one-off `window.location` read, so switching
  // tabs/ranges on this same card keeps the "Sign in to track" return path
  // current rather than snapping back to wherever the row first rendered
  // (Astra review, PR #212).
  const next = useCurrentPathAsNext()
  return (
    // A row of the panel's grouped list, not a card of its own: the panel
    // supplies the surface and the hairline above it (see PANEL_X).
    <div
      className={`${PANEL_X} py-[14px]`}
      data-owned={(v.quantity ?? 0) > 0 ? 'true' : 'false'}
      // The variant id is a database key, so it is unique on the page and is
      // not text anybody upstream can choose — which is the whole test a
      // landmark selector has to pass. The variant's DISPLAY NAME goes in the
      // label, where being prose is the point.
      //
      // The stepper inside this row is a WRITE control. Marking the row lets
      // Deck-E point at it and say "this is the reverse holo you own two of";
      // it does not and must not let him press anything (SPEC §9.2).
      data-decke-variant={v.variantId}
      data-decke-landmark={`[data-decke-variant="${v.variantId}"]`}
      data-decke-label={`the ${v.displayName} variant row`}
    >
      <div className={`${VARIANT_GRID} items-center`}>
        {/* Variant column */}
        <div className="flex min-w-0 items-start gap-[8px]">
          <span
            className="mt-[5px] inline-block h-[12px] w-[12px] shrink-0 rounded-[3px]"
            style={{ background: meta.fill }}
          />
          <div className="min-w-0">
            <div className="break-words text-[14px] font-bold text-text-primary">{v.displayName}</div>
            {v.provenance && <div className="break-words text-[14px] text-text-muted">{v.provenance}</div>}
            {/* "TCGplayer" is a single unbreakable word, so `truncate` here could
                only ever clip it to "TCGpl…" — which it did at 390px, where the
                variant column squeezes this to 54px against a 62px label. A short
                button label has no useful truncated form, so it keeps its ~98px
                intrinsic width instead of shrinking. */}
            {v.buyUrl && (
              <a
                href={v.buyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-[8px] inline-flex h-[30px] w-fit shrink-0 items-center gap-[6px] whitespace-nowrap rounded-lg bg-surface-tertiary px-[8px] text-[14px] font-bold text-text-primary hover:bg-action-default-hover"
              >
                <Icon name="external" size={14} className="shrink-0 text-action-brand" />
                <span>TCGplayer</span>
              </a>
            )}
          </div>
        </div>

        {/* Market Price column — spans full width on mobile (row 2), col 2 on gap+.
            On mobile it is indented past the swatch (12px + the 8px gap), so
            the price lines up under the variant's name and "Found in…" line
            instead of under the swatch. In the 84px desktop column "as of 5
            hours ago" broke over three lines; there the column header already
            says what the time is, so it drops the "as of" and fits on one. */}
        <div className="col-[1/-1] row-[2] min-w-0 pl-[20px] gap:col-[auto] gap:row-[auto] gap:pl-0 gap:text-right">
          {price && price.market != null ? (
            <div className="text-[16px] font-medium text-change-positive">{fmtPrice(price)}</div>
          ) : (
            <div className="text-[14px] text-text-muted">No price</div>
          )}
          {price?.pricedAt && (
            <div className="text-[12px] leading-[16px] text-text-muted gap:whitespace-nowrap">
              <span className="gap:hidden">as of </span>
              {fmtRelative(price.pricedAt)}
            </div>
          )}
        </div>

        {/* Quantity column — col 2 row 1 on mobile, col 3 on gap+. Logged out
            there is no quantity and nothing to adjust, so the stepper is
            replaced by the reason it is missing. */}
        <div className="col-[2] row-[1] flex justify-end gap:col-[auto] gap:row-[auto]">
          {v.quantity === undefined ? (
            // UXC-06: labelled "Sign in to track" but opened `?mode=signup` —
            // same mislabel as the rail's locked rows. `next` returns to this
            // exact card once signed in, rather than the generic default.
            <Link
              to="/auth"
              search={{ next } as never}
              className="flex h-[34px] items-center whitespace-nowrap rounded-lg border border-border-default px-[12px] text-[14px] font-semibold text-text-body hover:border-surface-quaternary hover:text-text-primary"
            >
              Sign in to track
            </Link>
          ) : (
            <QtyStepper v={v} color={meta.color} fill={meta.fill} quantity={v.quantity} onAdjust={onAdjust} />
          )}
        </div>
      </div>
    </div>
  )
}

function Attribute({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-[6px] text-[14px] text-text-muted">{label}</div>
      <div className="flex flex-wrap gap-[8px]">{children}</div>
    </div>
  )
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-[34px] items-center rounded-lg bg-surface-tertiary px-[12px] text-[14px] text-text-primary">
      {children}
    </span>
  )
}

const TABS = [
  { key: 'Card', label: 'Card' },
  { key: 'Price', label: 'Price' },
  { key: 'TCG', label: 'TCG' },
] as const

// The deck-scoped view is a TAB to the LEFT of Card, not a panel stacked above
// the card body. As a panel it repeated the card art and the name/set line that
// the body already shows a few hundred pixels below — the same card twice, once
// small and once large.
const DECK_TAB = { key: 'In this deck', label: 'In this deck' } as const

const PRICE_RANGES: { key: ValueRange; label: string }[] = [
  { key: '30d', label: '30D' },
  { key: '3m', label: '3M' },
  { key: '6m', label: '6M' },
  { key: '1y', label: '1Y' },
  { key: '18m', label: '18M' },
  { key: '2y', label: '2Y' },
]

/**
 * Observed market price over time, one line per PRINTING.
 *
 * Per printing, not per card, because "what is this worth" has a different
 * answer for the Normal and the Reverse Holofoil — collapsing them into one
 * line is the same conflation the `+N Variants` badge was making elsewhere.
 *
 * This tab read "Price history — coming soon" from the day it shipped while
 * `price_observation` accumulated the data the whole time; what was missing was
 * a reader, and (until 2026-08-29) a scheduled job to keep filling it.
 *
 * ── Why there is a band, and a caption under it ────────────────────────────
 * Old history is no longer daily. Past ~30 days it is weekly OHLC buckets, past
 * ~6 months monthly ones (migration 048), because daily-forever is ~6.6 GB a
 * year and does not fit. So the line is each period's CLOSE and the band is its
 * low-to-high range — 46.8% of real weekly buckets close at or near an extreme
 * of their own range, so a close-only line would quietly flatten out half the
 * movement it is being asked to show.
 *
 * The caption says which stretch is which grain. A chart whose left half is
 * smoother than its right half, with nothing saying why, reads as the market
 * having calmed down.
 *
 * Candlesticks are deliberately not this: a band plus the extremes' own dates
 * in the tooltip carries what a bucket actually licenses, at a fraction of the
 * ink, and the tooltip's wording is the same contract the endpoint's JSDoc
 * spells out for agents.
 */
function PriceTab({ cardId }: { cardId: string }) {
  const [range, setRange] = useState<ValueRange>('3m')
  const { data, isLoading, error } = useQuery({
    queryKey: ['card-prices', cardId, range],
    queryFn: ({ signal }) => api.cardPriceHistory(cardId, range, 'USD', signal),
  })

  const drawable = (data?.series ?? []).filter((s) => s.points.length > 0)
  const colors = seriesColors(drawable)
  const currency = data?.currency ?? 'USD'
  const fmt = (v: number) => fmtMoney(v, currency, 2)
  const series = drawable.map((s, i) => ({
    label: s.displayName,
    color: colors[i]!,
    points: chartPoints(s.points).map((cp, j) => {
      const src = s.points[j]!
      const note = [bucketRangeLabel(src, fmt), bucketDayLabel(src)].filter(Boolean).join(' · ')
      return note ? { ...cp, note } : cp
    }),
  }))
  const total = series.reduce((n, s) => n + s.points.length, 0)
  // The grain floors are global, so every printing is served the same tiers —
  // but a printing that only started being priced last month has no month
  // points, so read the caption off the LONGEST series rather than the first.
  const caption = grainCaption(
    drawable.reduce<typeof drawable[number]['points']>(
      (best, s) => (s.points.length > best.length ? s.points : best), [],
    ),
  )

  return (
    <div className={`${PANEL_X} pb-[16px] pt-[14px]`}>
      <div className="flex flex-wrap gap-[6px]">
        {PRICE_RANGES.map((r) => (
          <button
            key={r.key}
            onClick={() => setRange(r.key)}
            className={[
              'h-[28px] rounded-full px-[12px] text-[14px] font-semibold',
              range === r.key
                ? 'bg-action-primary text-action-primary-text'
                : 'bg-surface-tertiary text-text-body hover:bg-action-default-hover',
            ].join(' ')}
          >
            {r.label}
          </button>
        ))}
      </div>

      <div className="mt-[14px]">
        {isLoading && !data ? (
          <Spinner label="Loading prices…" />
        ) : error ? (
          <ErrorState message={(error as Error).message} />
        ) : total >= 2 ? (
          <>
            <ValueChart series={series} domain={rangeWindow(range)} currency={currency} height={200} />
            {/* Which stretch of the line is which grain. Only rendered when the
                series actually mixes grains — captioning an all-daily chart
                "daily since …" would imply coarser history exists before it. */}
            {caption && (
              <p className="mt-[8px] text-[14px] text-text-muted">
                {caption}. Band shows each period&apos;s low to high.
              </p>
            )}
            {/* One legend entry per printing. With a single printing the line
                needs no label — the card above it is the label. */}
            {series.length > 1 && (
              <div className="mt-[10px] flex flex-wrap gap-x-[14px] gap-y-[4px]">
                {series.map((s) => (
                  <span key={s.label} className="flex items-center gap-[6px] text-[14px] text-text-muted">
                    <span className="inline-block h-[8px] w-[8px] rounded-sm" style={{ background: s.color }} />
                    {s.label}
                  </span>
                ))}
              </div>
            )}
          </>
        ) : (
          // Honest about WHICH kind of nothing this is: a card nobody has ever
          // priced looks identical to a feed that has stopped, and the second is
          // a bug worth reporting while the first is not.
          <p className="py-[40px] text-center text-[14px] text-text-muted">
            {total === 1
              ? 'Only one price reading so far — a trend needs a second day.'
              : 'No recorded price history for this card in this window.'}
          </p>
        )}
      </div>
    </div>
  )
}

const FORMAT_LABEL: Record<string, string> = {
  standard: 'Standard',
  expanded: 'Expanded',
  glc: 'Gym Leader Challenge',
  unlimited: 'Unlimited',
}

/**
 * Format legality for one card.
 *
 * Fetched lazily — this is a tab, and the endpoint costs a catalogue round trip
 * for the reprint oracle that the other two tabs have no use for.
 *
 * The verified-on date is not decoration. The rules behind this are vendored
 * JSON with an `as_of` stamp (`apps/api/src/deck/data/_provenance.json`), and
 * rotation moves them roughly every April. A legality answer that does not say
 * how old its rulebook is invites being trusted past its expiry, which is the
 * exact failure the vendoring decision was made to avoid.
 */
function TcgTab({ cardId }: { cardId: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['card-legality', cardId],
    queryFn: ({ signal }) => api.cardLegality(cardId, signal),
  })

  if (isLoading) return <Spinner label="Checking formats…" />
  if (error) return <ErrorState message={(error as Error).message} className={PANEL_X} />
  if (!data) return null

  // The formats are rows of the panel's grouped list, like the variants on the
  // Card tab — not a stack of separate boxes inside it.
  return (
    <div>
      <ul className={PANEL_ROWS}>
        {data.formats.map((f) => (
          <li
            key={f.format}
            className={`flex flex-wrap items-center justify-between gap-[8px] ${PANEL_X} py-[12px]`}
          >
            <span className="text-[15px] font-semibold text-text-primary">
              {FORMAT_LABEL[f.format] ?? f.format}
            </span>
            {f.legal ? (
              <span className="flex items-center gap-[6px] text-[14px] font-bold text-change-positive">
                <Icon name="check" size={14} /> Legal
              </span>
            ) : (
              <span className="text-[14px] font-bold text-text-muted">Not legal</span>
            )}
            {/* The reason sits on its own line so a long ban citation does not
                squeeze the verdict off the row at 390px. */}
            {f.reasons.length > 0 && (
              <p className="w-full text-[14px] leading-[20px] text-text-muted">{f.reasons.join(' ')}</p>
            )}
          </li>
        ))}
      </ul>
      <p className={`border-t ${PANEL_RULE} ${PANEL_X} py-[12px] text-[14px] text-text-muted`}>
        {/* The app's own date style ("Jul 27, 2026"), not the raw ISO
            "2026-07-27" this line was the only place to show. */}
        Format rules verified {fmtCalendarDate(data.checkedAt.slice(0, 10))}.
      </p>
    </div>
  )
}


/** Search results cut a title off at about this many characters. */
const TITLE_MAX = 65
const DESCRIPTION_MAX = 155

function firstThatFits(candidates: string[], max: number): string {
  return candidates.find((c) => c.length <= max) ?? candidates[candidates.length - 1]!
}

/**
 * The card page's title and description. The name leads because it is what
 * people search for; the number is the raw printed one ("4/102", not the page's
 * padded "#004/102"), since that is what is typed. Prices, price history and
 * printings are only claimed when a printing has a USD market price, which is
 * what the variant rows show as TCGplayer's. Format legality is on every card's
 * TCG tab. Long names shed words from the end rather than overrunning the cut.
 */
function cardMeta(data: CardDetailResponse): PageMeta {
  const c = data.card
  const num = c.printedTotal ? `${c.number}/${c.printedTotal}` : c.number
  const lead = `${c.name} ${num}`
  const priced = data.variants.some((v) => v.prices.some((p) => p.currency === 'USD' && p.market != null))
  const title = firstThatFits(
    priced
      ? [`${lead} · ${c.set.name} price and details`, `${lead} · ${c.set.name} price`, `${lead} · ${c.set.name}`, lead]
      : [`${lead} · ${c.set.name} card details`, `${lead} · ${c.set.name}`, lead],
    TITLE_MAX,
  )
  const from = `${lead} from ${c.set.name}`
  const description = priced
    ? firstThatFits(
        [
          `${from}, with TCGplayer market prices, updated daily. See its printings, price history and format legality.`,
          `${from}, with TCGplayer market prices, updated daily.`,
        ],
        DESCRIPTION_MAX,
      )
    : firstThatFits([`${from}. See its printings, card details and format legality.`, `${from}.`], DESCRIPTION_MAX)
  return { title, description, path: catalogPath('series', c.series.slug, c.set.setId, c.number) }
}

// Standalone route (deep links / direct navigation to /series/$series/$set/$number).
// Renders the shared body inside the page Content column; on the set page the same
// body is rendered inside CardSheet instead.
export function CardDetail() {
  const { series, set, number } = useParams({ from: '/series/$series/$set/$number' })
  const cardId = `${set}-${number}`
  // The page's metadata is set HERE, not in CardDetailBody, because the body is
  // also the card sheet over the set, species and deck pages: a sheet that set
  // the title would relabel the page beneath it, and resetting on close would
  // wipe that page's own title. Same key as the body's query, so this reads the
  // one request rather than making a second.
  const { data, error } = useQuery({
    queryKey: ['card', cardId],
    queryFn: ({ signal }) => api.card(cardId, signal),
  })
  usePageMeta(
    data
      ? cardMeta(data)
      : error
        ? errorMeta(error, 'Card')
        : null,
  )
  return (
    <Content cap={1165}>
      <CardDetailBody cardId={cardId} backTo={{ series, set }} />
    </Content>
  )
}

/**
 * Below `nav` the art and the details stack. On a tablet (640–1067px) the
 * stack spanned the whole sheet or page: the art sat centred at 396px while
 * the name hugged the left edge, the copy-link button the right, and a variant
 * row put its price 700px from its name. Capped and centred, the column reads
 * as one piece, the way it does on a phone. From `nav` the two-column layout
 * takes over unchanged.
 */
const STACKED_CAP = 'mx-auto w-full max-w-[600px] nav:mx-0 nav:max-w-none'

/** The set's name, if any loaded view of that set is already in the cache. */
function cachedSetName(qc: QueryClient, setId: string): string | undefined {
  if (!setId) return undefined
  for (const [, d] of qc.getQueriesData<{ set?: { name?: string } }>({ queryKey: ['set', setId] })) {
    if (d?.set?.name) return d.set.name
  }
  return undefined
}

/**
 * What the card body shows while its card is on the way: the art's own box,
 * at the art's own size, with the spinner inside it.
 *
 * A bare spinner made the sheet open at about half height and then JUMP to
 * full height when the card landed (and the standalone page reflow the same
 * way). The art is the tallest thing in the body and its box is fixed by the
 * card's proportions, so reserving it means the sheet opens at the size it is
 * going to be. The detail column is left empty rather than faked.
 */
function CardDetailPlaceholder() {
  return (
    <div className={`flex flex-col gap-[32px] nav:flex-row ${STACKED_CAP}`} role="status" aria-label="Loading card…">
      <div
        className="relative mx-auto flex w-full max-w-[396px] shrink-0 items-center justify-center bg-surface-tertiary nav:mx-0"
        style={{ aspectRatio: CARD_ASPECT_RATIO_CSS, borderRadius: CARD_RADIUS_CSS }}
      >
        <Spinner inline size={32} className="text-action-primary" />
      </div>
      {/* Below nav the column stacks under the art; this holds the title
          block's height (name, set, number) so the sheet does not grow again
          when they arrive. */}
      <div className="min-h-[160px] min-w-0 flex-1 nav:min-h-0" />
    </div>
  )
}

// The card-detail body (hero art + variant table on a shared grid). Reused by both
// the standalone route above and the bottom-sheet below. It is keyed solely by
// `cardId`; the authoritative series-slug + set-id come from the card fetch, so any
// entry point (set page, species page, scanner) can open it without knowing the
// route params up front. `inSheet` swaps the standalone BackPill for sheet chrome.
function CardDetailBody({
  cardId,
  inSheet = false,
  backTo,
  deckSlot,
}: {
  cardId: string
  inSheet?: boolean
  // Optional immediate BackPill target for the standalone route, used only until
  // the card fetch resolves the authoritative series/set. Never passed in-sheet.
  backTo?: { series: string; set: string }
  // Deck-scoped content for this card, supplied by the deck builder. When
  // present it becomes the leading tab and the tab strip opens on it — the deck
  // is why you opened the card from a deck list.
  deckSlot?: ReactNode
}) {
  const tabs = deckSlot ? [DECK_TAB, ...TABS] : TABS
  const [tab, setTab] = useState(deckSlot ? DECK_TAB.key : 'Card')
  const [showAdditional, setShowAdditional] = useState(false)

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['card', cardId],
    queryFn: ({ signal }) => api.card(cardId, signal),
  })
  // Issue #49: the wrapper entrance fires while this is still a spinner.
  const enter = useLateEntrance(isLoading)

  // Series slug + set id are resolved from the fetched card (authoritative),
  // falling back to any caller-supplied hint before the fetch settles. The set id
  // also names the write lane the steppers queue on (lib/collectionWrites).
  const seriesSlug = data?.card.series.slug ?? backTo?.series ?? ''
  const setId = data?.card.set.setId ?? backTo?.set ?? ''

  // A11Y-01: the icon-only "copy link" button next to the title had no
  // accessible name AND no click handler at all — axe's `button-name` failed
  // on every card page, and the button did nothing when clicked, guessed or
  // not. Copies the standalone route's canonical URL (the same shape
  // `CardLink.tsx` builds for every other "link to this card" case), with the
  // same copy/feedback idiom the app already uses elsewhere (`AgentAccess.tsx`'s
  // `CopyButton`, `DeckBuilder.tsx`'s export buttons): swap the icon to a
  // checkmark and flip the accessible name for ~1.8s, `aria-live` so a screen
  // reader hears the result.
  const [linkCopied, setLinkCopied] = useState(false)
  useEffect(() => {
    if (!linkCopied) return
    const t = setTimeout(() => setLinkCopied(false), 1800)
    return () => clearTimeout(t)
  }, [linkCopied])
  const copyCardLink = useCallback(async () => {
    if (!data) return
    const path = `series/${seriesSlug}/${setId}/${data.card.number}`
    const url = `${window.location.origin}${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`
    try {
      await navigator.clipboard.writeText(url)
      setLinkCopied(true)
    } catch {
      window.prompt('Copy this link:', url)
    }
  }, [data, seriesSlug, setId])

  // Own/un-own a variant. The stepper shows the quantity asked for at once; the
  // server's answer — including the set's recomputed progress — is written back
  // into this card and every cached view of its set when it lands.
  const owned = useOwnedCounts(setId)
  const shown = data && {
    ...data,
    variants: data.variants.map((v) =>
      v.quantity === undefined ? v : { ...v, quantity: owned.shown(v.variantId, v.quantity) },
    ),
  }
  const onAdjust = (variantId: number, newQty: number) => {
    const variant = data?.variants.find((v) => v.variantId === variantId)
    if (data && variant) owned.set({ setId, card: { cardId, name: data.card.name }, variant }, newQty)
  }

  // Until the card lands, name the set from any view of it already loaded (you
  // usually came from it), so the back link does not read "Set" and then
  // widen into the set's name a moment later.
  const qc = useQueryClient()
  const setLabel = data?.card.set.name ?? cachedSetName(qc, setId) ?? 'Set'

  return (
    <>
      {!inSheet && (
        <div className="mb-[16px]">
          <BackPill to="/series/$series/$set" params={{ series: seriesSlug, set: setId }} label={setLabel} />
        </div>
      )}

      {isLoading && <CardDetailPlaceholder />}
      {error && <ErrorState {...errorState(error, 'Card', () => void refetch())} className={enter} />}

      {data && (
        <div className={`relative ${enter}`}>
          {/* blurred hero art behind everything */}
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-(--z-art) h-[400px]"
            style={{
              background: `linear-gradient(to bottom, var(--color-banner-gradient-top) 40%, var(--color-surface-primary)), url(${data.card.images.high}) center top/cover`,
              filter: 'blur(24px)',
              opacity: 0.5,
            }}
          />
          <div className={`flex flex-col gap-[32px] nav:flex-row ${STACKED_CAP}`}>
            {/* Hero image. On the two-column (desktop) layout it sticks to the
                top while the detail column scrolls — `self-start` is required or
                the flex row stretches the item and sticky has no slack to move
                in. True of every modal built on this body, not just the deck's. */}
            <div
              className="mx-auto w-full max-w-[396px] shrink-0 nav:mx-0 nav:sticky nav:top-0 nav:self-start"
              data-decke-card-image
              data-decke-landmark="[data-decke-card-image]"
              data-decke-label="the card image"
            >
              {/* UXC-03: the hero renders at up to 396px (`max-w-[396px]`
                  above), not the grid's 208px tile — without its own `sizes`
                  hint the browser picks the 245px `low.webp` candidate and
                  stretches it, which reads as blurry on any 1x desktop
                  screen. `92vw` mirrors the container's mobile width. */}
              <CardImage
                low={data.card.images.low}
                high={data.card.images.high}
                alt={data.card.name}
                eager
                sizes="(min-width: 1068px) 396px, 92vw"
              />
            </div>

            {/* detail column */}
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-[16px]">
                <h1 data-route-announcement={`${data.card.name} — ${data.card.set.name} ${fmtNumber(data.card.number)}`} className="text-[40px] font-bold leading-[44px] text-text-primary">{data.card.name}</h1>
                {/* The disc stays 36px; the `before:` box gives it the 44px
                    hit target a thumb needs, without moving the title. */}
                <button
                  type="button"
                  onClick={copyCardLink}
                  aria-label={linkCopied ? 'Link copied' : 'Copy link to this card'}
                  aria-live="polite"
                  className="relative flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full bg-surface-tertiary text-icon-default before:absolute before:-inset-1 before:content-[''] hover:bg-action-default-hover"
                >
                  <Icon name={linkCopied ? 'check' : 'link'} size={16} />
                </button>
              </div>
              <div className="mt-[10px] flex items-center gap-[10px]">
                {/* The card's own print line: for a set that prints its code,
                    the regulation box and the plate as THIS card prints them
                    ([G] [SVI EN]) — the only place the app shows a card's
                    regulation mark beside its set. */}
                <SetSymbolTile setId={data.card.set.setId} size={28} regulationMark={data.card.regulationMark} />
                <Link
                  to="/series/$series/$set"
                  params={{ series: seriesSlug, set: setId }}
                  search={CARD_SEARCH_DEFAULTS}
                  className="text-[16px] text-link hover:text-link-hover"
                >
                  {data.card.set.name}
                </Link>
              </div>
              <div className="mt-[6px] text-[14px] text-text-muted">
                {fmtNumber(data.card.number)}
                {data.card.printedTotal ? `/${fmtPrintedTotal(data.card.number, data.card.printedTotal)}` : ''}
              </div>

              {/* The tabbed panel: the strip is the panel's header and each
                  tab's content is its body (see PANEL_X). The surface and
                  radius are the app's panel vocabulary — DeckBuilder's panels
                  use the same three classes — so premium.css gives it the same
                  relief as every other raised panel, and classic gets the
                  border. The 6px header inset keeps the active tab's raised
                  tile (premium) off the panel's rounded corners. */}
              <div className="mt-[20px] rounded-xl border border-border-default bg-surface-secondary">
                <Tabs fill items={tabs} value={tab} onChange={setTab} className="px-[6px] pt-[4px]" />

                {tab === DECK_TAB.key && <div className={`${PANEL_X} pb-[16px]`}>{deckSlot}</div>}
                {tab === 'Card' && (
                  <CardTab
                    data={shown!}
                    showAdditional={showAdditional}
                    setShowAdditional={setShowAdditional}
                    onAdjust={onAdjust}
                  />
                )}
                {tab === 'Price' && <PriceTab cardId={cardId} />}
                {tab === 'TCG' && <TcgTab cardId={cardId} />}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ── Bottom-sheet wrapper ───────────────────────────────────────────────────────
// Card detail as a sheet that slides up over the set page (mobile) / a centred
// dialog (desktop). Mirrors ListModals' Modal for scrim / Escape / scroll-lock,
// adds an enter+exit slide animation. Closing is a route-search change owned by
// the caller (onClose) — SetDetail never unmounts, so its scroll/filter survive.
export function CardSheet({
  cardId,
  set,
  number,
  onClose,
  contextSlot,
  ariaLabel = 'Card details',
}: {
  // Two ways to key the sheet, both resolving to one cardId:
  //  • cardId  — species page / scanner, which carry the full id directly.
  //  • set + number — the set page, whose ?card= param is just the card number.
  // `series` is still accepted (the set page passes it) but no longer needed:
  // CardDetailBody resolves the series slug from the card fetch itself.
  cardId?: string
  series?: string
  set?: string
  number?: string
  onClose: () => void
  // Optional caller-supplied panel rendered above the shared card body, so a
  // surface can frame the card in its own terms (the deck builder shows copies,
  // shortfall and deck cost) without forking the sheet.
  contextSlot?: ReactNode
  ariaLabel?: string
}) {
  // Positioning, scroll-lock, focus, Escape, both animations, the drag and the
  // close control all live in Sheet. The card art is the heading here, so the
  // bar carries no title: just the grab handle and the shared ✕ (`SheetBar`).
  // On the two-column layout the art is sticky, and the scroll edge is told
  // to keep it whole while the detail column fades under the bar.
  return (
    <Sheet
      title="Card details"
      ariaLabel={ariaLabel}
      onClose={onClose}
      size="full"
      headerSlot={<SheetBar />}
      contentClassName="!px-4 !pt-1 nav:!px-6"
      scrollEdgePins="[data-decke-card-image]"
    >
      <CardDetailBody cardId={cardId ?? `${set}-${number}`} inSheet deckSlot={contextSlot} />
    </Sheet>
  )
}

function CardTab({
  data,
  showAdditional,
  setShowAdditional,
  onAdjust,
}: {
  data: import('../lib/api').CardDetailResponse
  showAdditional: boolean
  setShowAdditional: (v: boolean) => void
  onAdjust: (variantId: number, newQty: number) => void
}) {
  const c = data.card
  const standard = data.variants.filter((v) => v.tier === 'standard')
  const special = data.variants.filter((v) => v.tier === 'special')
  const buyUrl = data.variants.find((v) => v.buyUrl)?.buyUrl ?? null

  return (
    <>
      {/* variant table — the panel's first section. Its column header is the
          list's own first row (same inset, same grid, a rule under it), so it
          reads as the head of the rows below and not as a caption floating
          between the tabs and the first card. */}
      <div
        data-decke-variant-table
        data-decke-landmark="[data-decke-variant-table]"
        data-decke-label="the variant rows"
        data-decke-rank="container"
      >
        <div
          className={`${VARIANT_GRID} ${PANEL_X} items-center whitespace-nowrap pb-[8px] pt-[12px] text-[12px] font-bold uppercase tracking-wide text-text-secondary`}
        >
          <span>Variant</span>
          {/* Hidden on mobile (price label goes with the row, not the header
              column). One line: set in caps it is wider than its 84px track,
              and wrapping it to two lines knocked the whole header row out of
              line; right-aligned, the overflow runs into the gap, not into
              "Variant". */}
          <span className="hidden text-right gap:block">Market Price</span>
          <span className="text-right">Qty</span>
        </div>
        <div className={`${PANEL_ROWS} border-t ${PANEL_RULE}`}>
          {standard.map((v) => (
            <VariantRow key={v.variantId} v={v} onAdjust={onAdjust} />
          ))}
        </div>

        {special.length > 0 && (
          <div className={`border-t ${PANEL_RULE}`}>
            <button
              onClick={() => setShowAdditional(!showAdditional)}
              // PRESSABLE, and reviewed as such: the handler toggles one piece
              // of local state and does nothing else. The variant ROWS this
              // reveals contain quantity steppers, which are writes and are
              // deliberately not marked — revealing a control is not the same
              // capability as operating it.
              data-decke-additional-variants
              data-decke-landmark="[data-decke-additional-variants]"
              data-decke-label="the Additional Variants disclosure"
              data-decke-clickable
              aria-expanded={showAdditional}
              className={`flex w-full items-center gap-[8px] ${PANEL_X} py-[12px] text-[14px] font-semibold text-text-primary`}
            >
              <Icon name="chevron-down" size={18} className={showAdditional ? '' : '-rotate-90'} />
              Additional Variants ({special.length})
            </button>
            {showAdditional && (
              <div className={`${PANEL_ROWS} border-t ${PANEL_RULE}`}>
                {special.map((v) => (
                  <VariantRow key={v.variantId} v={v} onAdjust={onAdjust} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* buy + freshness — the page's price block, and the one thing on it a
          reader asks about by name ("is this one worth anything"). Wrapped so
          there is something to point AT: the market figures themselves are one
          column of the variant grid above and have no element of their own, so
          without this Deck-E could only ever ring a whole row. */}
      <div
        className={`border-t ${PANEL_RULE} ${PANEL_X} pb-[16px] pt-[14px]`}
        data-decke-price-block
        data-decke-landmark="[data-decke-price-block]"
        data-decke-label="the price and buying block"
        data-decke-rank="container"
      >
        {buyUrl && (
          <a
            href={buyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mb-[10px] inline-flex h-[40px] items-center gap-[8px] rounded-lg bg-action-brand px-[16px] text-[14px] font-bold text-action-brand-text hover:opacity-90"
          >
            <Icon name="external" size={16} /> Buy on TCGplayer
          </a>
        )}
        <p className="text-[14px] text-text-muted">
          Prices from TCGplayer and Cardmarket, updated daily. DeckPal earns nothing from these links.
        </p>
      </div>

      {/* attacks */}
      {c.attacks.length > 0 && (
        <div className={`border-t ${PANEL_RULE} ${PANEL_X} pt-[16px]`}>
          {c.attacks.map((a) => (
            <div key={a.name} className="mb-[16px]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-[8px]">
                  {a.cost && (
                    <span className="flex gap-[2px]">
                      {a.cost.split(',').map((t, i) => (
                        <EnergyIcon key={i} type={t.trim()} size={18} />
                      ))}
                    </span>
                  )}
                  <span className="font-display text-[16px] font-semibold text-text-primary">{a.name}</span>
                </div>
                {a.damage && (
                  <span className="text-[16px] font-bold text-text-primary">
                    <span className="mr-[8px] text-[14px] font-normal text-text-muted">Damage</span>
                    {a.damage}
                  </span>
                )}
              </div>
              {a.effect && <p className="mt-[4px] text-[14px] text-text-body">{a.effect}</p>}
            </div>
          ))}
        </div>
      )}

      {/* attribute grid */}
      <div className={`grid grid-cols-2 gap-x-[40px] gap-y-[32px] border-t ${PANEL_RULE} ${PANEL_X} pb-[24px] pt-[20px]`}>
        {c.types.length > 0 && (
          <Attribute label="Type">
            {c.types.map((t) => (
              <Chip key={t}>
                <EnergyIcon type={t} size={18} className="mr-[6px]" />
                {t}
              </Chip>
            ))}
          </Attribute>
        )}
        {c.hp != null && (
          <Attribute label="HP">
            <Chip>{c.hp}</Chip>
          </Attribute>
        )}
        {c.weaknesses.length > 0 && (
          <Attribute label="Weaknesses">
            {c.weaknesses.map((w) => (
              <Chip key={w.type}>
                <EnergyIcon type={w.type} size={18} className="mr-[6px]" />
                {w.value}
              </Chip>
            ))}
          </Attribute>
        )}
        {c.resistances.length > 0 && (
          <Attribute label="Resistances">
            {c.resistances.map((r) => (
              <Chip key={r.type}>
                <EnergyIcon type={r.type} size={18} className="mr-[6px]" />
                {r.value}
              </Chip>
            ))}
          </Attribute>
        )}
        {c.retreat != null && (
          <Attribute label="Retreat Cost">
            <Chip>
              {c.retreat === 0 ? (
                '—'
              ) : (
                <span className="flex gap-[2px]">
                  {Array.from({ length: c.retreat }).map((_, i) => (
                    <EnergyIcon key={i} type="colorless" size={18} />
                  ))}
                </span>
              )}
            </Chip>
          </Attribute>
        )}
        {c.evolvesFrom && (
          <Attribute label="Evolves From">
            <Chip>{c.evolvesFrom}</Chip>
          </Attribute>
        )}
        {c.artist && (
          <Attribute label="Illustrated By">
            <Chip>{c.artist}</Chip>
          </Attribute>
        )}
        {c.species.length > 0 && (
          <Attribute label="National Pokédex #">
            {c.species.map((s) => (
              <Chip key={s.speciesId}>{s.speciesId}</Chip>
            ))}
          </Attribute>
        )}
        {c.tags.length > 0 && (
          <Attribute label="Tags">
            {c.tags.map((t) => (
              <Chip key={t}>{t}</Chip>
            ))}
          </Attribute>
        )}
        {c.rarity && (
          <Attribute label="Rarity">
            <Chip>
              <RarityMark rarity={c.rarity} size={16} className="mr-[6px]" decorative />
              {c.rarity}
            </Chip>
          </Attribute>
        )}
        <Attribute label="Release Date">
          <Chip>{fmtCalendarDate(c.releasedOn)}</Chip>
        </Attribute>
      </div>
    </>
  )
}
