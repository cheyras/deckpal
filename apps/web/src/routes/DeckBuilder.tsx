import { useEffect, useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient, keepPreviousData, type QueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import {
  api, ApiError, type DeckDetail, type DeckCard, type DeckFormat, type Violation, type CardRef, type RevertResult,
} from '../lib/api'
import { Content, Spinner, ErrorState, BackPill, Button, Tabs, EmptyState, buttonClass } from '../components/ui'
import { Modal, ConfirmModal } from '../components/ListModals'
import { Icon } from '../components/Icon'
import { KebabMenu } from '../components/KebabMenu'
import { EnergyIcon, ENERGY_TYPES } from '../components/EnergyIcon'
import { fmtUsd, fmtPrice } from '../lib/format'
import { FORMAT_META, LegalBadge } from './deckShared'
import { type DeckSearch, type DeckTab, DECK_SEARCH_DEFAULTS } from './deckSearch'
import { CardSheet } from './CardDetail'
import { VariantChip } from '../components/VariantChip'
import { CardImage } from '../components/CardImage'
import { StrategyTab } from './deck/StrategyTab'
import { BattlesTab } from './deck/BattlesTab'
import { HistoryTab } from './deck/HistoryTab'
import { useLateEntrance } from '../lib/lateEntrance'
import { CARD_ASPECT_RATIO_CSS, CARD_RADIUS_CSS } from '../lib/cardGeometry'
import { applyAnswer, save, useLane, write, writeFailureText } from '../lib/writes'
import { showToast } from '../lib/toast'

const FORMATS: DeckFormat[] = ['standard', 'expanded', 'glc', 'unlimited']
const SECTION_TITLE = { pokemon: 'Pokémon', trainer: 'Trainer', energy: 'Energy' } as const

/** A deck row's write-lane item: one printing of one card. */
const rowKey = (c: { cardId: string; variantId: number }) => `row:${c.cardId}:${c.variantId}`

/** Undo a delete: the deck comes back out of Recently deleted. */
function restoreDeck(qc: QueryClient, id: string, name: string): void {
  void save(`deck:${id}`, {
    item: 'restore',
    send: (signal) => api.restoreDeck(id, signal),
    onSaved: () => void qc.invalidateQueries({ queryKey: ['decks'] }),
    refresh: () => void qc.invalidateQueries({ queryKey: ['decks'] }),
    failure: `Couldn't restore ${name}. It's still in Recently deleted.`,
    retry: () => restoreDeck(qc, id, name),
  })
}

// Basic energy cards are named "<Type> Energy" (DeckCard carries no per-card type
// field), so infer the energy symbol from the leading word for the energy section.
function basicEnergyType(card: DeckCard): string | null {
  if (card.category !== 'Energy') return null
  const first = card.name.split(/\s+/)[0]?.toLowerCase()
  return first && ENERGY_TYPES.includes(first) ? first : null
}

/** The name the API gives the same file (`export/router.ts`), for the saved download. */
function deckPdfFilename(name: string): string {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return `deck-${slug || 'deck'}.pdf`
}

/**
 * A small card thumbnail that degrades to the plain skeleton box. The deck
 * screens used bare <img>, so art that failed to load (offline, a cold image
 * tier) drew the browser's broken-image glyph with the card name spilling out
 * of a 37px box, next to the same name in text.
 */
function Thumb({ low, high, alt, width, className = '' }: { low: string; high?: string; alt: string; width: number; className?: string }) {
  return (
    <div className={`shrink-0 ${className}`} style={{ width }}>
      <CardImage low={low} high={high ?? low} alt={alt} radius={4} sizes={`${width}px`} />
    </div>
  )
}

// ── Format selector + GLC type picker ─────────────────────────────────────────
function FormatSelector({ deck, glcTypes, onFormat, onGlcType }: {
  deck: DeckDetail['deck']; glcTypes: string[]
  onFormat: (f: DeckFormat) => void; onGlcType: (t: string) => void
}) {
  return (
    <div className="flex flex-col gap-[10px]">
      <div className="text-[14px] font-bold uppercase tracking-wide text-text-muted">Format</div>
      <div className="grid grid-cols-2 gap-[6px]">
        {FORMATS.map((f) => {
          const active = deck.formatCode === f
          return (
            <button key={f} onClick={() => onFormat(f)}
              className={`rounded-lg px-[10px] py-[8px] text-[14px] font-bold ${active ? 'bg-action-primary-strong text-action-primary-strong-text' : 'bg-surface-tertiary text-text-secondary hover:bg-action-default-hover'}`}>
              {FORMAT_META[f].short}
            </button>
          )
        })}
      </div>
      {deck.formatCode === 'glc' && (
        <label className="flex items-center justify-between gap-[8px] text-[14px] text-text-secondary">
          <span className="font-semibold">Deck type</span>
          <EnergyIcon type={deck.glcType ?? glcTypes[0]} size={20} className="shrink-0" />
          <select value={deck.glcType ?? glcTypes[0]} onChange={(e) => onGlcType(e.target.value)}
            className="h-[34px] flex-1 rounded-lg border border-border-default bg-surface-primary px-[10px] text-[14px] text-text-primary">
            {glcTypes.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      )}
    </div>
  )
}

// ── Legality panel: the orange "Not Legal" disclosure, EVERY failing rule ─────
function ViolationThumbs({ ids, refs }: { ids: number[] | undefined; refs: Record<string, CardRef> }) {
  if (!ids || ids.length === 0) return null
  const shown = ids.slice(0, 8)
  return (
    <div className="mt-[8px] flex flex-wrap gap-[4px]">
      {shown.map((id) => {
        const r = refs[String(id)]
        if (!r) return null
        return <span key={id} title={`${r.name} (${r.setId.toUpperCase()} ${r.number})`}><Thumb low={r.image} alt={r.name} width={33} className="rounded ring-1 ring-border-default" /></span>
      })}
      {ids.length > shown.length && <span className="self-center text-[14px] text-text-muted">+{ids.length - shown.length}</span>}
    </div>
  )
}

function LegalityPanel({ detail, onDisclose }: { detail: DeckDetail; onDisclose: () => void }) {
  const { validation: v, cardRefs } = detail
  const errors = v.violations.filter((x) => x.severity === 'error')
  const warnings: (Violation | { code: string; message: string })[] = [...v.violations.filter((x) => x.severity === 'warning'), ...v.warnings]
  return (
    <div className="rounded-xl border border-border-default bg-surface-secondary p-[16px]">
      <div className="flex items-center justify-between">
        <LegalBadge legal={v.legal} big onClick={v.legal ? undefined : onDisclose} />
        <span className="text-[14px] text-text-muted">{v.counts.total}/60</span>
      </div>
      {v.legal ? (
        <p className="mt-[10px] text-[14px] text-text-secondary">
          This deck is legal for {FORMAT_META[detail.deck.formatCode].label}. All construction rules pass.
        </p>
      ) : (
        <div className="mt-[12px] flex flex-col gap-[10px]">
          <p className="text-[14px] text-text-muted">{errors.length} rule{errors.length === 1 ? '' : 's'} failing:</p>
          {errors.map((x, i) => (
            <div key={i} className="rounded-lg bg-surface-tertiary/60 p-[10px]" style={{ borderLeft: '3px solid var(--color-warning)' }}>
              <div className="text-[14px] font-bold text-text-primary">{x.message}</div>
              <div className="mt-[2px] text-[14px] text-text-muted">{x.rule}</div>
              <ViolationThumbs ids={x.card_ids} refs={cardRefs} />
            </div>
          ))}
        </div>
      )}
      {warnings.length > 0 && (
        <div className="mt-[12px] flex flex-col gap-[6px] border-t border-divider-subtle pt-[10px]">
          {warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-[6px] text-[14px] text-text-muted">
              <Icon name="alert" size={13} className="mt-[1px] shrink-0" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}
      <div className="mt-[12px] flex items-center justify-between border-t border-divider-subtle pt-[10px] text-[14px] text-text-muted">
        <span>Pokémon {v.counts.pokemon} · Trainer {v.counts.trainer} · Energy {v.counts.energy}</span>
      </div>
      <div className="mt-[4px] text-[14px] text-text-muted">Legality data verified {v.format_data_checked_at}.</div>
    </div>
  )
}

// ── Deck-list row with quantity stepper ───────────────────────────────────────
// The deck-scoped header of the card sheet. The thumbnails in the list are tiny,
// so the sheet leads with the card at a readable size and answers the questions
// that only make sense *inside a deck* — copies run, shortfall against your
// collection, and what those copies cost — before the shared card body.
// The expansion code printed on the card next to its collector number ("PBL"),
// shown alongside TCGdex's internal set id ("ME05") — which is the id the app
// keys on but is printed nowhere, so it is not what a player reads off the card
// in hand (issue #57). Outlined rather than filled so it does not read as a
// second regulation mark, which sits right beside it and IS a filled chip.
function PrintedSetCode({ code }: { code: string | null }) {
  if (!code) return null
  return (
    <span className="whitespace-nowrap rounded px-[4px] font-bold text-text-body ring-1 ring-border-default" title="Code printed on the card">
      {code}
    </span>
  )
}

function OwnedAs({ sources, owned, quantity }: { sources: DeckCard['ownedAs']; owned: number; quantity: number }) {
  if (!sources?.length) return null
  const printing = (source: DeckCard['ownedAs'][number]) => `${source.setCode} ${source.number}${source.quantity > 1 ? ` ×${source.quantity}` : ''}`
  const prefix = owned < quantity ? `${owned}/${quantity} owned as ` : 'Owned as '
  const full = `${prefix}${sources.map(printing).join(', ')}`
  const short = `${prefix}${sources.slice(0, 2).map(printing).join(', ')}${sources.length > 2 ? ` +${sources.length - 2}` : ''}`
  return (
    <span className={`min-w-0 max-w-full truncate ${owned < quantity ? 'text-text-muted' : 'text-change-positive'}`} title={full}>
      <span aria-hidden="true">{short}</span><span className="sr-only">{full}</span>
    </span>
  )
}

function DeckCardContext({ entries, offending, onSet, onAdd, onPin }: {
  /** Every printing of this card that is in the deck, in deck order. */
  entries: DeckCard[]
  offending: boolean
  onSet: (variantId: number, q: number) => void
  onAdd: (variantId: number) => void
  onPin: (variantId: number, pinExact: boolean) => void
}) {
  const first = entries[0]!
  const totalQty = entries.reduce((n, e) => n + e.quantity, 0)
  const totalOwned = entries.reduce((n, e) => n + Math.min(e.owned, e.quantity), 0)
  const short = Math.max(0, totalQty - totalOwned)
  const lineTotal = entries.reduce<number | null>((n, e) => {
    const unit = e.price?.market ?? null
    if (unit == null) return n
    return (n ?? 0) + unit * e.quantity
  }, null)

  // The card's full printing list, for "add another printing" — same query
  // key the card sheet itself uses, so this is a cache read, not a request.
  const cardDetail = useQuery({ queryKey: ['card', first.cardId], queryFn: ({ signal }) => api.card(first.cardId, signal) })
  const inDeck = new Set(entries.map((e) => e.variantId))
  const otherPrintings = (cardDetail.data?.variants ?? []).filter((v) => !inDeck.has(v.variantId))
  const [pickerOpen, setPickerOpen] = useState(false)

  return (
    <div className="mt-[16px]">
      {/* One row per PRINTING in the deck (migration 051): 2 Normal + 1
          Reverse Holofoil is two rows, each with its own count, owned number
          and price — the exact shape the owner asked for on 2026-08-12.

          Neither the art nor the name/set heading is repeated here — the card
          body renders both immediately above this tab strip, and showing them
          again was the same card twice, once small and once large. */}
      <div className="flex flex-col gap-[6px]">
        {entries.map((e) => {
          const unit = e.price?.market ?? null
          return (
            <div key={e.variantId} className="flex items-center justify-between gap-[12px] rounded-lg bg-surface-secondary px-[12px] py-[10px]">
              <div className="flex min-w-0 flex-wrap items-center gap-x-[8px] gap-y-[2px] text-[14px] text-text-muted">
                {e.variant && <VariantChip variant={e.variant} className="text-text-body" />}
                <span className="whitespace-nowrap">{e.setId.toUpperCase()} {e.number}</span>
                {e.setCode && <PrintedSetCode code={e.setCode} />}
                {e.regulationMark && <span className="rounded bg-surface-tertiary px-[4px] font-bold">{e.regulationMark}</span>}
                {e.ownedAs?.length ? <OwnedAs sources={e.ownedAs} owned={e.owned} quantity={e.quantity} /> : <span className={`whitespace-nowrap ${e.owned >= e.quantity ? 'text-change-positive' : ''}`}>{e.owned}/{e.quantity} owned</span>}
                {unit != null && <span className="whitespace-nowrap text-change-positive">{fmtPrice(e.price)}</span>}
              </div>
              {/* same mutation the deck row uses, so the tab is not read-only */}
              <div className="flex shrink-0 items-center gap-[8px]">
                <button onClick={() => onSet(e.variantId, e.quantity - 1)} aria-label="Decrease copies" className="flex h-[28px] w-[28px] items-center justify-center rounded-md bg-surface-tertiary text-text-primary hover:bg-action-default-hover">
                  <Icon name="minus" size={13} />
                </button>
                <span className="w-[22px] text-center text-[16px] font-bold text-text-primary">{e.quantity}</span>
                <button onClick={() => onSet(e.variantId, e.quantity + 1)} aria-label="Increase copies" className="flex h-[28px] w-[28px] items-center justify-center rounded-md bg-surface-tertiary text-text-primary hover:bg-action-default-hover">
                  <Icon name="plus" size={13} />
                </button>
                <button
                  onClick={() => onPin(e.variantId, !e.pinExact)}
                  aria-label={e.pinExact ? `Allow equivalent printings for ${e.name}` : `Count only this exact printing of ${e.name}`}
                  aria-pressed={e.pinExact}
                  title={e.pinExact ? 'Only this printing counts' : 'Only count this printing'}
                  className={`rounded-md border px-[7px] py-[5px] text-[12px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary ${e.pinExact ? 'border-action-primary text-action-primary' : 'border-border-default text-text-secondary hover:bg-action-default-hover'}`}
                >{e.pinExact ? 'Pinned' : 'Pin'}</button>
              </div>
            </div>
          )
        })}
      </div>

      {/* The other printings this card exists as — the variant picker of the
          add flow, put where the printings are already on screen. */}
      {otherPrintings.length > 0 && (
        <div className="mt-[8px]">
          {pickerOpen ? (
            <div className="flex flex-col gap-[4px]">
              {otherPrintings.map((v) => (
                <button
                  key={v.variantId}
                  onClick={() => { setPickerOpen(false); onAdd(v.variantId) }}
                  className="flex items-center justify-between rounded-lg bg-surface-tertiary px-[12px] py-[8px] text-[14px] text-text-body hover:bg-action-default-hover"
                >
                  <span className="truncate font-semibold">{v.displayName}</span>
                  <span className="shrink-0 text-action-primary">+ Add</span>
                </button>
              ))}
            </div>
          ) : (
            <button onClick={() => setPickerOpen(true)} className="text-[14px] font-semibold text-action-primary hover:underline">
              + Add another printing ({otherPrintings.length} more)
            </button>
          )}
        </div>
      )}

      {offending && (
        <div className="mt-[12px] flex items-start gap-[8px] rounded-lg bg-warning/10 px-[10px] py-[8px] text-[14px] text-warning">
          <span className="mt-[1px] shrink-0"><Icon name="alert" size={14} /></span>
          <span>This card breaks a rule for the deck's current format — see the legality panel.</span>
        </div>
      )}

      <div className="mt-[12px] grid grid-cols-3 gap-[8px]">
        <div className="rounded-lg bg-surface-secondary px-[10px] py-[8px]">
          <div className="text-[14px] text-text-muted">You own</div>
          <div className={`text-[15px] font-bold ${short === 0 ? 'text-change-positive' : 'text-text-primary'}`}>
            {totalOwned} / {totalQty}
          </div>
        </div>
        <div className="rounded-lg bg-surface-secondary px-[10px] py-[8px]">
          <div className="text-[14px] text-text-muted">Still needed</div>
          <div className={`text-[15px] font-bold ${short > 0 ? 'text-text-primary' : 'text-change-positive'}`}>
            {short === 0 ? 'None' : short}
          </div>
        </div>
        <div className="rounded-lg bg-surface-secondary px-[10px] py-[8px]">
          <div className="text-[14px] text-text-muted">Deck cost</div>
          <div className="text-[15px] font-bold text-change-positive">{fmtUsd(lineTotal)}</div>
        </div>
      </div>
    </div>
  )
}

function DeckRow({ card, offending, showVariant, onSet, onRemove, onOpen, onPin }: {
  card: DeckCard; offending: boolean; showVariant: boolean; onSet: (q: number) => void; onRemove: () => void; onOpen: () => void; onPin: () => void
}) {
  return (
    <div className={`flex flex-col gap-[4px] rounded-lg p-[6px] pr-[8px] sm:flex-row sm:items-center sm:gap-[10px] ${offending ? 'bg-[rgba(255,157,66,0.10)] ring-1 ring-[rgba(255,157,66,0.5)]' : 'hover:bg-surface-tertiary/60'}`}>
      {/* Card identity opens the deck-scoped sheet; the steppers keep their own
          hit targets so tapping +/−/× never opens it by accident. */}
      <button
        onClick={onOpen}
        className="flex w-full min-w-0 flex-1 items-center gap-[10px] rounded-lg text-left"
        aria-label={`Details for ${card.name}`}
      >
        <Thumb low={card.images.low} high={card.images.high} alt={card.name} width={37} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-[6px]">
            {basicEnergyType(card) && <EnergyIcon type={basicEnergyType(card)!} size={16} className="shrink-0" />}
            <span className="truncate text-[16px] font-semibold text-text-primary">{card.name}</span>
            {offending && <span className="shrink-0 text-warning"><Icon name="alert" size={13} /></span>}
          </div>
          {/* At 14px these four items no longer fit on one line at 390px, and
              each was breaking INSIDE itself ("SWSH1 / 1", "0/1 / owned").
              Each item is atomic — nowrap — and the row wraps BETWEEN them. */}
          <div className="flex flex-wrap items-center gap-x-[8px] gap-y-[2px] text-[14px] text-text-muted">
            <span className="whitespace-nowrap">{card.setId.toUpperCase()} {card.number}</span>
            {showVariant && card.variant && <VariantChip variant={card.variant} className="font-medium" />}
            <PrintedSetCode code={card.setCode} />
            {card.regulationMark && <span className="rounded bg-surface-tertiary px-[4px] font-bold">{card.regulationMark}</span>}
            {card.ownedAs?.length ? <OwnedAs sources={card.ownedAs} owned={card.owned} quantity={card.quantity} /> : <span className={`whitespace-nowrap ${card.have ? 'text-change-positive' : 'text-text-muted'}`}>{card.owned >= card.quantity ? 'owned' : `${card.owned}/${card.quantity} owned`}</span>}
            <span className="whitespace-nowrap text-change-positive">{fmtPrice(card.price)}</span>
          </div>
        </div>
      </button>
      {/* Drawn small so the row stays a row; under a thumb each control gets a
          44px box (`touch-hit`) and the gaps open up enough that neighbouring
          boxes barely meet, so a tap on − cannot land on Pin.
          On a phone the controls sit on their own line, and they start under
          the card's name (thumb 37 + gap 10 = 47px) rather than hugging the
          right edge: the right edge is where Deck-E's launcher floats, and a
          right-aligned − / + / × passed under it on every scroll and sat there
          at rest. The indent gives way on the narrowest phones so the whole
          cluster, "Pinned" and ×'s 44px touch box included, still ends ~7px
          short of the launcher: 22px of page and row padding + INDENT + the
          cluster's touch-box width (~208px with "Pinned") must stay within
          100vw − 84px (the launcher's 56 + 20 inset, + 8). Full 47px from
          360px up; 7px at 320px. From `sm` up the row is one line again.
          `ms-` (logical) is for consistency only: the app has no RTL support,
          and the launcher is pinned physically right, so in an RTL layout this
          clearance would not hold and the row would need the mirror rule. */}
      <div className="ms-[clamp(0px,calc(100vw_-_313px),47px)] flex shrink-0 self-start items-center gap-[5px] pointer-coarse:gap-3 sm:ms-0 sm:self-auto">
        <button
          onClick={onPin}
          aria-label={card.pinExact ? `Allow equivalent printings for ${card.name}` : `Count only this exact printing of ${card.name}`}
          aria-pressed={card.pinExact}
          title={card.pinExact ? 'Only this printing counts' : 'Only count this printing'}
          className={`touch-hit rounded-md border px-[6px] py-[4px] text-[12px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary ${card.pinExact ? 'border-action-primary text-action-primary' : 'border-border-default text-text-secondary hover:bg-action-default-hover'}`}
        >{card.pinExact ? 'Pinned' : 'Pin'}</button>
        <button onClick={() => onSet(card.quantity - 1)} aria-label={`Decrease ${card.name}`} className="touch-hit flex h-[26px] w-[26px] items-center justify-center rounded-md bg-surface-tertiary text-text-primary hover:bg-action-default-hover">
          <Icon name="minus" size={13} />
        </button>
        <span className="w-[20px] text-center text-[14px] font-bold text-text-primary">{card.quantity}</span>
        <button onClick={() => onSet(card.quantity + 1)} aria-label={`Increase ${card.name}`} className="touch-hit flex h-[26px] w-[26px] items-center justify-center rounded-md bg-surface-tertiary text-text-primary hover:bg-action-default-hover">
          <Icon name="plus" size={13} />
        </button>
        <button onClick={onRemove} aria-label={`Remove ${card.name}`} className="touch-hit ml-[2px] flex h-[26px] w-[26px] items-center justify-center rounded-md text-icon-default hover:bg-action-danger-fill hover:text-action-danger-text">
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  )
}

// ── Add-cards modal (reuses /search, can filter the pool by format) ───────────
const ADD_PAGE_SIZE = 30

function DeckAddModal({ format, onClose, onAdd, isAdding, wasAdded }: {
  format: DeckFormat; onClose: () => void; onAdd: (card: { cardId: string; name: string }, qty: number) => void
  isAdding: (cardId: string) => boolean
  /** Saved since the picker opened — said on the tile, since the deck itself is hidden behind the picker. */
  wasAdded: (cardId: string) => boolean
}) {
  const [term, setTerm] = useState('')
  const [debounced, setDebounced] = useState('')
  const [qty, setQty] = useState(1)
  const [legalOnly, setLegalOnly] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 300)
    return () => clearTimeout(t)
  }, [term])

  // THE POOL FILTER RUNS ON THE SERVER, over the whole catalogue, with the
  // validator's own rule (`?legal=`). It used to run here, on one 30-card page
  // sorted by name, from a hard-coded mark list: "Pikachu" has 243 prints and
  // none of the first 30 is H, I or J, so this said there were no legal
  // Pikachu while 50 exist. Unlimited has no pool, so it has no filter.
  const canFilter = format !== 'unlimited'
  const legal = legalOnly && canFilter ? format : null
  const search = useInfiniteQuery({
    queryKey: ['deckSearch', debounced, legal],
    queryFn: ({ pageParam, signal }) => {
      const p = new URLSearchParams({ pageSize: String(ADD_PAGE_SIZE), sort: 'name', page: String(pageParam) })
      if (debounced) p.set('q', debounced)
      if (legal) p.set('legal', legal)
      return api.searchCards(p, signal)
    },
    initialPageParam: 1,
    getNextPageParam: (last) => (last.pagination.page < last.pagination.pageCount ? last.pagination.page + 1 : undefined),
    enabled: debounced.length > 0,
  })
  const data = search.data
  const results = data?.pages.flatMap((pg) => pg.cards) ?? []
  const total = data?.pages[0]?.pagination.total ?? 0
  const rule = data?.pages[0]?.legal?.rule ?? null
  const poolName = `the ${FORMAT_META[format].label} card pool`

  return (
    <Modal title="Add Cards" onClose={onClose} wide>
      <div className="flex flex-col gap-[14px]">
        <div className="flex flex-wrap items-center gap-[12px]">
          <label className="relative flex h-[46px] flex-1 items-center" style={{ minWidth: 220 }}>
            <span className="pointer-events-none absolute left-[14px] text-icon-default"><Icon name="search" size={20} /></span>
            <input autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search cards by name or number…"
              className="h-[46px] w-full rounded-lg border border-border-default bg-surface-primary pl-[44px] pr-[12px] text-[15px] text-text-primary placeholder:text-text-muted" />
          </label>
          {/* A group, not a <label>: a label with no `for` activates the first
              button inside it, so a tap on the words "per add" took one off. */}
          <div role="group" aria-label="Copies per add" className="flex items-center gap-[8px] text-[14px] font-semibold text-text-secondary">
            <div className="flex items-center gap-[6px]">
              <button type="button" aria-label="One fewer per add" onClick={() => setQty((q) => Math.max(1, q - 1))} className="touch-hit flex h-[30px] w-[30px] items-center justify-center rounded-md bg-surface-tertiary text-text-primary"><Icon name="minus" size={14} /></button>
              <span className="w-[20px] text-center text-[15px] font-bold text-text-primary">{qty}</span>
              <button type="button" aria-label="One more per add" onClick={() => setQty((q) => q + 1)} className="touch-hit flex h-[30px] w-[30px] items-center justify-center rounded-md bg-surface-tertiary text-text-primary"><Icon name="plus" size={14} /></button>
            </div>
            per add
          </div>
        </div>
        {canFilter && (
          <div className="flex flex-col gap-[2px]">
            <label className="flex items-center gap-[8px] text-[14px] text-text-secondary">
              <input type="checkbox" checked={legalOnly} onChange={(e) => setLegalOnly(e.target.checked)} />
              Only cards in {poolName}
            </label>
            {/* The rule comes from the server's format data, so a rotation
                changes this sentence without a web release. */}
            {legal && rule && <p className="pl-[21px] text-[14px] text-text-muted">{rule} Reprints of a legal card count too.</p>}
          </div>
        )}

        {/* Opens at the height results will need, so the first answer does
            not throw the sheet up the screen (as in ListModals' picker). */}
        <div className="min-h-[60dvh] nav:min-h-[min(56dvh,480px)]">
          {!debounced && <div className="py-[40px] text-center text-[14px] text-text-muted">Start typing to find cards to add.</div>}
          {debounced && search.isFetching && !data && <div className="py-[40px] text-center text-[14px] text-text-muted">Searching…</div>}
          {data && results.length === 0 && <div className="py-[40px] text-center text-[14px] text-text-muted">No cards match “{debounced}”{legal ? ` in ${poolName}` : ''}.</div>}
          {results.length > 0 && (
            <div className="mb-[10px] text-[14px] text-text-muted">
              {results.length < total ? `Showing ${results.length} of ${total}` : `${total} card${total === 1 ? '' : 's'}`}
            </div>
          )}
          <div className="grid gap-[12px]" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))' }}>
            {results.map((c) => {
              const adding = isAdding(c.cardId)
              const added = !adding && wasAdded(c.cardId)
              return (
                <button key={c.cardId} onClick={() => onAdd(c, qty)} disabled={adding}
                  className="group flex flex-col rounded-lg border border-transparent p-[6px] text-left hover:border-border-default hover:bg-surface-tertiary disabled:opacity-50">
                  <div className="relative overflow-hidden" style={{ borderRadius: CARD_RADIUS_CSS }}>
                    <CardImage low={c.images.low} high={c.images.high} alt={c.name} sizes="160px" />
                    {/* Held visible while adding and once added: touch has no hover. */}
                    <span className={`absolute inset-0 flex items-center justify-center gap-[6px] bg-black/40 text-[14px] font-bold text-white ${adding || added ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                      {adding ? 'Adding…' : added ? <><Icon name="check" size={16} /> Added</> : `+ Add ${qty}`}
                    </span>
                    {c.regulationMark && <span className="absolute left-[4px] top-[4px] rounded bg-surface-primary/80 px-[4px] text-[14px] font-bold text-text-secondary">{c.regulationMark}</span>}
                  </div>
                  <span className="mt-[4px] truncate text-[16px] font-medium text-text-primary">{c.name}</span>
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] text-text-muted">{c.set.setId.toUpperCase()} {c.number}</span>
                    <span className="text-[14px] text-change-positive">{fmtPrice(c.price)}</span>
                  </div>
                </button>
              )
            })}
          </div>
          {search.hasNextPage && (
            <button type="button" onClick={() => void search.fetchNextPage()} disabled={search.isFetchingNextPage}
              className="mx-auto mt-[16px] flex h-[42px] items-center rounded-full bg-surface-tertiary px-[18px] text-[14px] font-bold text-text-primary hover:bg-action-default-hover disabled:opacity-60">
              {search.isFetchingNextPage ? 'Loading…' : `Show ${Math.min(ADD_PAGE_SIZE, total - results.length)} more`}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

// ── Test-hand modal ───────────────────────────────────────────────────────────
function TestHandModal({ deckId, onClose }: { deckId: string; onClose: () => void }) {
  const [seed, setSeed] = useState<number | undefined>(undefined)
  const { data, isFetching, error: handError, refetch: retryHand } = useQuery({
    queryKey: ['testhand', deckId, seed],
    queryFn: ({ signal }) => api.testHand(deckId, seed, signal),
  })
  const reshuffle = () => { setSeed((Math.random() * 0xffffffff) >>> 0) }
  return (
    <Modal title="Test Hand" onClose={onClose} wide>
      <div className="flex flex-col gap-[16px]">
        {/* A failed draw used to leave "Shuffling…" on screen for good. */}
        {!data && !handError && <div className="py-[40px] text-center text-[14px] text-text-muted">Shuffling…</div>}
        {!data && handError && (
          <div role="alert" className="flex flex-col items-center gap-[10px] py-[40px] text-center text-[14px] text-text-muted">
            Couldn’t deal a test hand right now.
            <Button variant="secondary" size="sm" onClick={() => void retryHand()}>Retry</Button>
          </div>
        )}
        {data && (
          <>
            <div className="flex flex-wrap items-center gap-x-[20px] gap-y-[6px] text-[14px]">
              <span className={data.mulligans > 0 || data.keepable === false ? 'font-bold text-warning' : 'font-bold text-change-positive'}>
                {data.keepable === false ? 'No keepable hand' : data.mulligans === 0 ? 'Keepable hand' : `${data.mulligans} mulligan${data.mulligans === 1 ? '' : 's'}`}
              </span>
              {/* A hand that cannot be kept starts no game, so nobody draws for it. */}
              {data.keepable !== false && <span className="text-text-muted">Opponent draws <span className="font-bold text-text-primary">{data.opponentDraws}</span></span>}
              <span className="text-text-muted">Basics in deck <span className="font-bold text-text-primary">{data.basicPokemonCount}</span></span>
              <span className="text-text-muted">P(mulligan) <span className="font-bold text-text-primary">{data.mulliganChancePct}%</span></span>
            </div>
            <p className="text-[14px] text-text-muted">{data.note}</p>
            <div className="grid grid-cols-4 gap-[10px] sm:grid-cols-7">
              {data.hand.map((c, i) => (
                <div key={i} className="flex flex-col items-center gap-[4px]">
                  <div className={`relative overflow-hidden ${c.isBasicPokemon ? 'ring-2 ring-change-positive' : ''}`} style={{ borderRadius: CARD_RADIUS_CSS }}>
                    {c.image ? <CardImage low={c.image} high={c.image} alt={c.name} sizes="120px" /> : <div className="w-full bg-surface-tertiary" style={{ aspectRatio: CARD_ASPECT_RATIO_CSS }} />}
                  </div>
                  {/* leading under the font size stacked a two-line name onto itself. */}
                  <span className="line-clamp-2 text-center text-[14px] leading-[17px] text-text-secondary">{c.name}</span>
                </div>
              ))}
            </div>
            <div className="text-[14px] text-text-muted">Green ring = Basic Pokémon (a keepable hand needs at least one). Seed <span className="font-mono">{data.seed}</span>.</div>
          </>
        )}
        <div className="flex justify-end gap-[10px]">
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button onClick={reshuffle} loading={isFetching}>
            <Icon name="shuffle" size={16} /> {isFetching ? 'Shuffling…' : 'Reshuffle'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

// ── Export modal ──────────────────────────────────────────────────────────────
function ExportModal({ deckId, onClose }: { deckId: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const { data, error, refetch } = useQuery({ queryKey: ['export', deckId], queryFn: ({ signal }) => api.exportDeck(deckId, 'ptcgl', signal) })
  const copy = async () => {
    if (!data) return
    try { await navigator.clipboard.writeText(data.text); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch { /* clipboard unavailable */ }
  }
  return (
    <Modal title="Export to PTCG Live" onClose={onClose} wide>
      <div className="flex flex-col gap-[12px]">
        <p className="text-[14px] text-text-muted">Copy this list and paste it into Pokémon TCG Live’s deck importer.</p>
        <textarea readOnly value={data?.text ?? (error ? '' : 'Loading…')} rows={16}
          className="rounded-lg border border-border-default bg-surface-primary px-[14px] py-[10px] font-mono text-[14px] leading-[19px] text-text-primary" />
        {error && (
          <div className="flex items-center justify-between gap-[10px] text-[14px] text-warning">
            <span>Couldn’t export this deck.</span>
            <button onClick={() => void refetch()} className="rounded-full bg-surface-tertiary px-[12px] py-[6px] font-bold text-text-primary hover:bg-action-default-hover">Retry</button>
          </div>
        )}
        {data && data.warnings.length > 0 && (
          <div className="flex flex-col gap-[6px] rounded-lg border border-warning/40 bg-warning/10 p-[10px]">
            {data.warnings.map((w, i) => (
              <div key={i} className="flex gap-[8px] text-[14px] leading-[17px] text-text-primary">
                <Icon name="alert" size={14} className="mt-[1px] shrink-0 text-warning" />
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-[10px]">
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button onClick={copy} disabled={!data}>
            <Icon name={copied ? 'check' : 'copy'} size={16} /> {copied ? 'Copied!' : 'Copy to Clipboard'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

// ── Buy-missing modal ─────────────────────────────────────────────────────────
// Deep-link-first (same UX as PurchaseSetMenu): the primary action opens the
// TCGplayer Mass Entry cart link(s) from GET /decks/:id/massentry; the copyable
// Mass Entry text is the fallback. Pricing still supplies the value summary and
// the per-card missing list.
function BuyMissingModal({ deckId, onClose }: { deckId: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const { data, error: pricingError, refetch: retryPricing } = useQuery({ queryKey: ['pricing', deckId], queryFn: ({ signal }) => api.deckPricing(deckId, signal) })
  const { data: me, error: meError } = useQuery({ queryKey: ['deck-massentry', deckId], queryFn: ({ signal }) => api.deckMassEntry(deckId, signal) })
  const copy = async () => {
    const text = me?.text || data?.massEntryText
    if (!text) return
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch { /* clipboard unavailable */ }
  }
  return (
    <Modal title="Buy Missing Cards" onClose={onClose} wide>
      <div className="flex flex-col gap-[14px]">
        {/* A failed pricing request used to leave "Pricing…" on screen for good. */}
        {!data && !pricingError && <div className="py-[30px] text-center text-[14px] text-text-muted">Pricing…</div>}
        {!data && pricingError && (
          <div role="alert" className="flex flex-col items-center gap-[10px] py-[30px] text-center text-[14px] text-text-muted">
            Couldn’t price this deck right now.
            <Button variant="secondary" size="sm" onClick={() => void retryPricing()}>Retry</Button>
          </div>
        )}
        {data && (
          <>
            <div className="flex flex-wrap items-center gap-x-[24px] gap-y-[6px] text-[14px]">
              <span className="text-text-muted">Deck value <span className="font-bold text-change-positive">{fmtUsd(data.totalUsd)}</span></span>
              <span className="text-text-muted">You own <span className="font-bold text-change-positive">{fmtUsd(data.ownedValueUsd)}</span></span>
              <span className="text-text-muted">Missing <span className="font-bold text-warning">{fmtUsd(data.missingValueUsd)}</span> ({data.missing.length} card{data.missing.length === 1 ? '' : 's'})</span>
            </div>
            {data.missing.length === 0 ? (
              <div className="rounded-lg bg-surface-tertiary/60 p-[16px] text-center text-[14px] text-change-positive">You own every card in this deck!</div>
            ) : (
              <>
                {/* primary: cart deep link(s) */}
                {me && me.urls.length > 0 && (
                  <div className="flex flex-col gap-[8px]">
                    {me.urls.length > 1 && (
                      <p className="text-[14px] text-text-muted">The list is split into {me.urls.length} links — open each one; they all add to the same cart.</p>
                    )}
                    {me.urls.map((u, i) => (
                      <a key={u} href={u} target="_blank" rel="noreferrer"
                        className="flex h-[44px] items-center justify-center gap-[8px] rounded-full bg-action-primary text-[14px] font-bold text-action-primary-text hover:bg-action-primary-hover">
                        <Icon name="cart" size={16} />
                        {me.urls.length > 1 ? `Open TCGplayer cart — link ${i + 1} of ${me.urls.length}` : 'Fill TCGplayer cart'}
                      </a>
                    ))}
                    <p className="rounded-lg bg-surface-tertiary px-[12px] py-[10px] text-[14px] leading-[17px] text-text-secondary">
                      Tip: once the cart fills, open TCGplayer’s <span className="font-semibold text-text-primary">Cart Optimizer</span> (inside
                      the cart) — its consolidation mode finds the fewest sellers, or a single seller with everything, so it all ships in one package.
                    </p>
                  </div>
                )}
                {meError != null && <p className="text-[12px] text-warning">Couldn’t build the cart link — use the copy list below instead.</p>}
                <div className="flex max-h-[300px] flex-col gap-[6px] overflow-y-auto pr-[4px]">
                  {data.missing.map((m) => (
                    <div key={m.cardId} className="flex items-center gap-[10px] rounded-lg bg-surface-tertiary/50 p-[6px] pr-[10px]">
                      <Thumb low={m.image} alt={m.name} width={31} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[16px] font-semibold text-text-primary">{m.missingQty}× {m.name}</div>
                        <div className="text-[14px] text-text-muted">{m.setId.toUpperCase()} {m.number} · {fmtUsd(m.lineTotal)}</div>
                      </div>
                      {m.buyUrl && (
                        <a href={m.buyUrl} target="_blank" rel="noreferrer" className="flex h-[32px] items-center gap-[6px] rounded-full bg-surface-tertiary px-[12px] text-[12px] font-bold text-text-primary hover:bg-action-default-hover">
                          <Icon name="cart" size={14} /> Buy
                        </a>
                      )}
                    </div>
                  ))}
                </div>
                {me && me.unlinkable.length > 0 && (
                  <div className="text-[12px] leading-[18px] text-text-muted">
                    <span className="font-semibold text-text-secondary">Not on TCGplayer ({me.unlinkable.length}):</span>{' '}
                    {me.unlinkable.map((u) => `${u.name} ${u.setId.toUpperCase()} ${u.number}`).join(', ')} — not in the cart link, buy elsewhere.
                  </div>
                )}
                {me?.warnings
                  .filter((w) => !w.includes('no TCGplayer product')) // already rendered above
                  .map((w) => <p key={w} className="text-[12px] text-warning">{w}</p>)}
                {/* fallback: copy the Mass Entry text */}
                <div className="flex items-center justify-between border-t border-divider-subtle pt-[10px]">
                  <span className="text-[12px] font-bold uppercase tracking-wide text-text-muted">Mass Entry list (fallback)</span>
                  <button onClick={copy} className="flex items-center gap-[6px] text-[12px] font-semibold text-link hover:text-link-hover">
                    <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy list'}
                  </button>
                </div>
                <textarea readOnly value={me?.text ?? data.massEntryText} rows={Math.min(6, data.missing.length)}
                  className="w-full resize-none rounded-lg border border-border-default bg-surface-primary p-[10px] font-mono text-[12px] leading-[17px] text-text-secondary" />
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────
export function DeckBuilder() {
  const { id } = useParams({ from: '/decks/$id' })
  const search = useSearch({ from: '/decks/$id' }) as DeckSearch
  const navigate = useNavigate({ from: '/decks/$id' })
  const qc = useQueryClient()
  const key = ['deck', id] as const
  const patchSearch = (p: Partial<DeckSearch>) => navigate({ search: { ...search, ...p } as never, resetScroll: false })

  const { data, isLoading, error, refetch } = useQuery({ queryKey: key, queryFn: ({ signal }) => api.deck(id, signal), placeholderData: keepPreviousData })
  // Issue #49: the wrapper entrance fires while this is still a spinner.
  const enter = useLateEntrance(isLoading && !data)

  const [showAdd, setShowAdd] = useState(false)
  const [showTest, setShowTest] = useState(false)
  const [showExport, setShowExport] = useState(false)
  const [showBuy, setShowBuy] = useState(false)
  const [showDelete, setShowDelete] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  // Export PDF fetches with the session's Bearer header and saves the result;
  // a plain link to the route 401s for every signed-in user (`api.downloadPdf`).
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const exportPdf = async (name: string) => {
    setPdfBusy(true)
    setPdfError(null)
    try {
      await api.downloadPdf(api.deckPdfPath(id), deckPdfFilename(name))
    } catch (err) {
      setPdfError(err instanceof ApiError ? err.message : 'Could not prepare the PDF.')
    } finally {
      setPdfBusy(false)
    }
  }
  // Cards added since the picker opened, so a finished add says so on its tile.
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set())
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const setDetail = (d: DeckDetail) => qc.setQueryData(key, d)
  const invalidateSideQueries = () => {
    qc.invalidateQueries({ queryKey: ['testhand', id] })
    qc.invalidateQueries({ queryKey: ['export', id] })
    qc.invalidateQueries({ queryKey: ['pricing', id] })
    qc.invalidateQueries({ queryKey: ['deck-massentry', id] })
    qc.invalidateQueries({ queryKey: ['decks'] })
    // Card edits amend or bump the deck version (the auto-bump rule), so the
    // version timeline + per-version battle rollups are stale after any of them.
    qc.invalidateQueries({ queryKey: ['deck-versions', id] })
    qc.invalidateQueries({ queryKey: ['battle-logs', id] })
  }
  // Each answer is the whole deck; applyAnswer keeps an older in-flight read of
  // it from landing afterwards and undoing the edit on screen.
  const adopt = async (d: DeckDetail) => {
    await applyAnswer(qc, [key], () => setDetail(d))
    invalidateSideQueries()
  }
  const refreshDeck = () => {
    void qc.invalidateQueries({ queryKey: key })
    invalidateSideQueries()
  }

  // ── Writes ──────────────────────────────────────────────────────────────────
  // Every edit to this deck queues on its lane (lib/writes.ts). Each answer is
  // the WHOLE deck, so one request at a time is what keeps an older answer from
  // replacing a newer one (QUAL-06); and each row's count is an absolute target,
  // so a burst of taps sends the last one asked for rather than every step.
  const laneKey = `deck:${id}`
  const lane = useLane(laneKey)
  const laneVersion = lane.getVersion()
  const named = `“${data?.deck.name ?? 'this deck'}”`

  const setCopies = (c: DeckCard, quantity: number, before = c.quantity, restorePin?: boolean) => {
    const target = Math.max(0, Math.min(60, quantity))
    const deckName = named
    void save(laneKey, {
      item: rowKey(c),
      intent: target,
      // PATCH is an absolute upsert (0 removes the printing), which makes every
      // count change — the × included — safe to retry and to undo.
      send: (signal) => api.setDeckCardQuantity(id, c.cardId, target, c.variantId, signal, restorePin),
      onSaved: adopt,
      failure: target === 0 ? `Couldn't remove ${c.name} from ${deckName}.` : `Couldn't change ${c.name} to ${target} in ${deckName}.`,
      refresh: refreshDeck,
      retry: () => setCopies(c, target, before, restorePin),
      success: target === 0 && before > 0 ? { message: `Removed ${c.name} from ${deckName}.`, undo: () => setCopies(c, before, 0, c.pinExact) } : undefined,
    })
  }

  const pinCard = (c: DeckCard, pinExact: boolean) => {
    void save(laneKey, {
      item: `${rowKey(c)}:pin`,
      intent: pinExact,
      send: (signal) => api.setDeckCardPin(id, c.cardId, c.variantId, pinExact, signal),
      onSaved: adopt,
      failure: `Couldn't ${pinExact ? 'pin' : 'unpin'} ${c.name} in ${named}.`,
      refresh: refreshDeck,
      retry: () => pinCard(c, pinExact),
    })
  }

  // Adds from the search picker are ADDITIVE on the server ("2 more"), so a
  // repeat is two more, not the same two: no Retry, and the tile stays
  // disabled while one is saving so a double tap cannot double the add.
  const addCard = (card: { cardId: string; name: string }, quantity: number) => {
    const deckName = named
    void save(laneKey, {
      item: `add:${card.cardId}`,
      send: (signal) => api.addDeckCard(id, card.cardId, quantity, undefined, signal),
      onSaved: async (d) => {
        await adopt(d)
        setAdded((prev) => new Set(prev).add(card.cardId))
      },
      failure: `Couldn't add ${quantity} × ${card.name} to ${deckName}.`,
      refresh: refreshDeck,
    })
  }

  const rename = (name: string) => {
    const from = named
    void save(laneKey, {
      item: 'name',
      intent: name,
      send: (signal) => api.updateDeck(id, { name }, signal),
      onSaved: adopt,
      failure: `Couldn't rename ${from} to “${name}”.`,
      refresh: refreshDeck,
      retry: () => rename(name),
    })
  }

  const setFormat = (formatCode: DeckFormat, glcType?: string) => {
    const deckName = named
    void save(laneKey, {
      item: 'format',
      intent: { formatCode, glcType: glcType ?? null },
      send: (signal) => api.updateDeck(id, { formatCode, ...(glcType ? { glcType } : {}) }, signal),
      onSaved: adopt,
      failure: `Couldn't change ${deckName} to ${FORMAT_META[formatCode].label}.`,
      refresh: refreshDeck,
      retry: () => setFormat(formatCode, glcType),
    })
  }

  // The confirm dialog stays open on failure and says why, in place.
  const deleteDeck = () => {
    setDeleteError(null)
    const deckName = named
    void write(laneKey, { item: 'delete', send: (signal) => api.deleteDeck(id, signal) }).then((o) => {
      if (o.status === 'failed') return setDeleteError(writeFailureText(`Couldn't delete ${deckName}.`, o.error))
      if (o.status !== 'saved') return
      void qc.invalidateQueries({ queryKey: ['decks'] })
      navigate({ to: '/decks' })
      showToast({ tone: 'info', message: `Moved ${deckName} to Recently deleted.`, action: { label: 'Undo', run: () => restoreDeck(qc, id, deckName) } })
    })
  }

  // The deck as the person should see it: the server's copy with every write
  // that is still saving already applied. When one fails it stops being
  // pending, and that row, name or format is back to the server's.
  const detail = useMemo(() => {
    if (!data) return data
    const name = lane.intent<string>('name')
    const format = lane.intent<{ formatCode: DeckFormat; glcType: string | null }>('format')
    const cards = data.cards
      .map((c) => {
        const quantity = lane.intent<number>(rowKey(c))
        const pinExact = lane.intent<boolean>(`${rowKey(c)}:pin`)
        return quantity === undefined && pinExact === undefined ? c : {
          ...c, quantity: quantity ?? c.quantity, pinExact: pinExact ?? c.pinExact,
        }
      })
      .filter((c) => c.quantity > 0)
    return { ...data, cards, deck: { ...data.deck, ...(name !== undefined ? { name } : {}), ...format } }
    // laneVersion stands in for `lane`: one stable object whose intents change underneath.
  }, [data, lane, laneVersion])
  const deck = detail?.deck

  // Battle count for the tab label. Same key/params as BattlesTab's default view
  // (all versions, page 1) so the two share one cache entry.
  const { data: logsData } = useQuery({
    queryKey: ['battle-logs', id, 'all', 1],
    queryFn: ({ signal }) => api.battleLogs(id, {}, signal),
    enabled: Boolean(detail),
  })
  const battleCount = logsData?.totals.total

  const tabs: { key: DeckTab; label: string }[] = [
    { key: 'cards', label: 'Cards' },
    { key: 'strategy', label: 'Strategy' },
    { key: 'battles', label: battleCount != null ? `Battles (${battleCount})` : 'Battles' },
    { key: 'history', label: 'History' },
  ]

  // Strategy saves return the full DeckDetail; the current version's snapshot
  // was amended in place, so version details are stale.
  const onStrategySaved = (d: DeckDetail) => {
    setDetail(d)
    qc.invalidateQueries({ queryKey: ['deck-versions', id] })
  }

  // Revert returns DeckDetail (+ revert bookkeeping) — adopt it and land the
  // user on the Cards tab to see the restored list.
  const onReverted = (d: DeckDetail & { revert: RevertResult }) => {
    setDetail(d)
    invalidateSideQueries()
    patchSearch({ tab: 'cards' })
  }

  // cards that any error violation references → highlight in place (BEHAVIOR-SPEC §8.4)
  const offending = useMemo(() => {
    const set = new Set<string>()
    if (!detail) return set
    for (const v of detail.validation.violations) {
      if (v.severity !== 'error' || !v.card_ids) continue
      for (const cid of v.card_ids) {
        const ref = detail.cardRefs[String(cid)]
        if (ref) set.add(ref.cardId)
      }
    }
    return set
  }, [detail])

  // Resolved from the live deck (not frozen at open time) so the sheet's copies,
  // owned count and cost re-render as the underlying mutations settle. ALL of
  // the card's printings, in deck order — the "In this deck" tab shows the
  // variants that are actually in the deck, each with its own count.
  const sheetEntries = useMemo(
    () => (search.card ? (detail?.cards ?? []).filter((c) => c.cardId === search.card) : []),
    [detail, search.card],
  )
  const sheetCard = sheetEntries[0] ?? null
  // Cards the deck holds as more than one printing — their rows must SAY
  // which printing each is, or two identical-looking lines differ only in
  // price and read as a bug.
  const multiPrint = useMemo(() => {
    const seen = new Map<string, number>()
    for (const c of detail?.cards ?? []) seen.set(c.cardId, (seen.get(c.cardId) ?? 0) + 1)
    return new Set([...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id))
  }, [detail])

  const grouped = useMemo(() => {
    const cards = detail?.cards ?? []
    const q = search.q.trim().toLowerCase()
    const base = search.missing ? cards.filter((c) => c.owned < c.quantity) : cards
    const filtered = q ? base.filter((c) => c.name.toLowerCase().includes(q) || c.number.toLowerCase().includes(q)) : base
    const sortFn = (a: DeckCard, b: DeckCard) => {
      if (search.sort === 'name') return a.name.localeCompare(b.name)
      if (search.sort === 'quantity') return b.quantity - a.quantity
      if (search.sort === 'price') return (b.price?.market ?? 0) - (a.price?.market ?? 0)
      return (a.numberSort ?? '').localeCompare(b.numberSort ?? '')
    }
    const by = (s: DeckCard['section']) => filtered.filter((c) => c.section === s).sort(sortFn)
    return { pokemon: by('pokemon'), trainer: by('trainer'), energy: by('energy'), shown: filtered.length }
  }, [detail, search.q, search.sort, search.missing])

  return (
    <Content cap={1240}>
      <div className="mb-[16px]"><BackPill to="/decks" label="Deck Builder" /></div>
      {isLoading && !data && <Spinner label="Loading deck…" />}
      {/* A deck that is not there was deleted (restorable from the Deck
          Builder) or the link is wrong — not "Something went wrong". */}
      {error && !data && error instanceof ApiError && error.status === 404 ? (
        <EmptyState className={`mt-[24px] ${enter}`} icon="deck" title="Deck not found" body="It may have been deleted, or the link is wrong. Deleted decks can be restored from the Deck Builder.">
          <Link to="/decks" className={buttonClass('secondary')}>
            Go to Deck Builder
          </Link>
        </EmptyState>
      ) : (
        error && <ErrorState message={(error as Error).message} className={enter} onRetry={() => void refetch()} />
      )}

      {detail && deck && (
        <div className={`flex flex-col gap-[20px] lg:flex-row lg:items-start ${enter}`}>
          {/* left: deck list */}
          <div className="min-w-0 flex-1">
            {/* The kebab shares the badge row rather than floating beside the whole
                header block. Under the old `items-start` it aligned its TOP edge to
                the badges' top, and it is 40px tall against their ~26px, so its
                centre sat ~7px below theirs — visibly off, with nothing to read the
                offset as deliberate (issue #48). Sitting in the row it belongs to,
                `items-center` does the alignment for free, and the deck name below
                gets the full width instead of ending at the kebab. */}
            <div
              data-decke-deck-header
              data-decke-landmark="[data-decke-deck-header]"
              data-decke-label="the deck header"
              data-decke-rank="container"
            >
              <div className="flex items-center justify-between gap-[12px]">
                <div className="flex min-w-0 flex-wrap items-center gap-[8px]">
                  <span className="inline-flex items-center gap-[5px] rounded-full bg-surface-tertiary px-[10px] py-[3px] text-[14px] font-bold text-text-secondary">
                    {FORMAT_META[deck.formatCode].short}
                    {deck.formatCode === 'glc' && deck.glcType && (
                      <>
                        <span>·</span>
                        <EnergyIcon type={deck.glcType} size={14} />
                        {deck.glcType}
                      </>
                    )}
                  </span>
                  <LegalBadge legal={deck.legal} />
                </div>
                <KebabMenu
                  ariaLabel="Deck options"
                  size={40}
                  items={[
                    { key: 'delete', label: 'Delete deck', icon: 'close', danger: true, onSelect: () => setShowDelete(true) },
                  ]}
                />
              </div>
              <div className="mt-[6px] min-w-0">
                {editingName ? (
                  <input
                    autoFocus defaultValue={deck.name} onFocus={() => setNameDraft(deck.name)}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={() => { setEditingName(false); if (nameDraft.trim() && nameDraft !== deck.name) rename(nameDraft.trim()) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                    className="w-full max-w-[420px] rounded-lg border border-border-default bg-surface-primary px-[10px] py-[4px] text-[26px] font-bold text-text-primary" />
                ) : (
                  <h1 onClick={() => setEditingName(true)} title="Click to rename" className="cursor-text text-[28px] font-bold leading-[36px] text-text-primary">{deck.name}</h1>
                )}
              </div>
            </div>

            {/* tabs — Cards · Strategy · Battles (n) · History */}
            <Tabs
              items={tabs}
              value={search.tab}
              onChange={(key) => patchSearch({ tab: key as DeckTab })}
              className="mt-[16px]"
            />

            {search.tab === 'strategy' && <StrategyTab deckId={id} strategyMd={deck.strategyMd} onSaved={onStrategySaved} />}
            {search.tab === 'battles' && <BattlesTab deckId={id} currentVersion={deck.version} />}
            {search.tab === 'history' && <HistoryTab deckId={id} onReverted={onReverted} />}

            {search.tab === 'cards' && (
            <>
            {/* controls */}
            <div className="mt-[16px] flex flex-wrap items-center gap-[10px]">
              <button onClick={() => setShowAdd(true)} className="flex h-[42px] items-center gap-[8px] rounded-full bg-action-primary px-[18px] text-[14px] font-bold text-action-primary-text hover:bg-action-primary-hover">
                <Icon name="plus" size={16} /> Add Cards
              </button>
              {/* Filter, sort and Missing have nothing to act on in an empty deck. */}
              {detail.cards.length > 0 && (<>
              <label className="relative flex h-[42px] flex-1 items-center" style={{ minWidth: 180, maxWidth: 320 }}>
                <span className="pointer-events-none absolute left-[12px] text-icon-default"><Icon name="search" size={18} /></span>
                <input value={search.q} onChange={(e) => patchSearch({ q: e.target.value })} placeholder="Filter deck…"
                  className="h-[42px] w-full rounded-lg border border-border-default bg-surface-primary pl-[38px] pr-[12px] text-[14px] text-text-primary placeholder:text-text-muted" />
              </label>
              <select value={search.sort} onChange={(e) => patchSearch({ sort: e.target.value as DeckSearch['sort'] })}
                className="h-[42px] rounded-lg border border-border-default bg-surface-primary px-[10px] text-[14px] text-text-primary">
                <option value="section">Sort: Section</option>
                <option value="name">Sort: Name</option>
                <option value="quantity">Sort: Quantity</option>
                <option value="price">Sort: Price</option>
              </select>
              <button onClick={() => patchSearch({ missing: !search.missing })} aria-pressed={search.missing}
                title="Show only cards you still need copies of"
                className={`h-[42px] rounded-lg border px-[14px] text-[14px] font-semibold ${search.missing ? 'border-action-primary bg-action-primary text-action-primary-text' : 'border-border-default bg-surface-primary text-text-secondary hover:bg-surface-tertiary'}`}>
                Missing
              </button>
              </>)}
            </div>

            {/* sections */}
            {/* The deck's card list, marked as one region rather than per row.
                A DeckRow carries the quantity stepper, which is a WRITE control
                — pointing at the list is the useful half and is all SPEC §9.2
                allows until the reviewed clickable-marking pass exists. */}
            <div
              className="mt-[18px] flex flex-col gap-[18px]"
              data-decke-deck-cards
              data-decke-landmark="[data-decke-deck-cards]"
              data-decke-label="the deck's card list"
              data-decke-rank="container"
            >
              {detail.cards.length === 0 ? (
                // The shared empty state, as "This list is empty" uses — this
                // hand-built one set its title smaller and in the text face.
                <EmptyState icon="deck" title="This deck is empty">
                  <Button onClick={() => setShowAdd(true)}>
                    <Icon name="plus" size={16} /> Add Cards
                  </Button>
                </EmptyState>
              ) : grouped.shown === 0 ? (
                // Filters composed to nothing. Distinguish "deck fully owned"
                // (Missing on, no text filter) from "no matches".
                <div className="flex flex-col items-center gap-[8px] rounded-xl border border-dashed border-border-default py-[40px] text-center">
                  {search.missing && !search.q.trim() && detail.cards.every((c) => c.owned >= c.quantity) ? (
                    <>
                      <Icon name="check" size={32} className="text-change-positive" />
                      <div className="text-[15px] font-bold text-text-primary">You own every card in this deck</div>
                      <div className="text-[14px] text-text-muted">Nothing is missing — turn off the Missing filter to see the full list.</div>
                    </>
                  ) : (
                    <>
                      <Icon name="search" size={32} className="text-icon-muted" />
                      <div className="text-[15px] font-bold text-text-primary">No cards match</div>
                      <div className="text-[14px] text-text-muted">
                        {search.missing ? 'No missing cards match the current filter.' : 'Nothing in this deck matches the filter.'}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                (['pokemon', 'trainer', 'energy'] as const).map((sec) => {
                  const rows = grouped[sec]
                  if (rows.length === 0) return null
                  const count = rows.reduce((n, c) => n + c.quantity, 0)
                  return (
                    <div key={sec}>
                      <div className="mb-[8px] flex items-center gap-[8px] text-[14px] font-bold text-text-secondary">
                        <span className="uppercase tracking-wide">{SECTION_TITLE[sec]}</span>
                        <span className="text-text-muted">({count})</span>
                      </div>
                      <div className="flex flex-col gap-[4px]">
                        {rows.map((c) => (
                          <DeckRow key={`${c.cardId}:${c.variantId}`} card={c} offending={offending.has(c.cardId)}
                            showVariant={multiPrint.has(c.cardId) || c.variant?.isPrimary === false}
                            onSet={(q) => setCopies(c, q)}
                            onRemove={() => setCopies(c, 0)}
                            onPin={() => pinCard(c, !c.pinExact)}
                            onOpen={() => patchSearch({ card: c.cardId })} />
                        ))}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
            </>
            )}
          </div>

          {/* right: sticky sidebar */}
          <div className="flex w-full flex-col gap-[14px] lg:sticky lg:top-[92px] lg:w-[340px] lg:shrink-0">
            <div className="rounded-xl border border-border-default bg-surface-secondary p-[16px]">
              <FormatSelector
                deck={deck} glcTypes={detail.glcTypes}
                onFormat={(f) => setFormat(f)}
                onGlcType={(t) => setFormat('glc', t)}
              />
            </div>

            <LegalityPanel detail={detail} onDisclose={() => { /* already expanded */ }} />

            <div className="rounded-xl border border-border-default bg-surface-secondary p-[16px]">
              <div className="flex items-center justify-between text-[14px]">
                <span className="text-text-muted">Total</span>
                <span className={`font-bold ${detail.counts.total === 60 ? 'text-text-primary' : 'text-warning'}`}>{detail.counts.total}/60</span>
              </div>
              <div className="mt-[6px] flex items-center justify-between text-[14px]">
                <span className="text-text-muted">Deck value</span>
                <span className="font-bold text-change-positive">{fmtUsd(deck.valueUsd)}</span>
              </div>
              <div className="mt-[14px] flex flex-col gap-[8px]">
                <button onClick={() => setShowTest(true)} className="flex h-[42px] items-center justify-center gap-[8px] rounded-full bg-surface-tertiary text-[14px] font-bold text-text-primary hover:bg-action-default-hover">
                  <Icon name="shuffle" size={16} /> Test Hand
                </button>
                <button onClick={() => setShowBuy(true)} className="flex h-[42px] items-center justify-center gap-[8px] rounded-full bg-surface-tertiary text-[14px] font-bold text-text-primary hover:bg-action-default-hover">
                  <Icon name="cart" size={16} /> Buy Missing Cards
                </button>
                <button onClick={() => setShowExport(true)} className="flex h-[42px] items-center justify-center gap-[8px] rounded-full bg-surface-tertiary text-[14px] font-bold text-text-primary hover:bg-action-default-hover">
                  <Icon name="download" size={16} /> Export to PTCG Live
                </button>
                <button type="button" onClick={() => void exportPdf(deck.name)} disabled={pdfBusy} className="flex h-[42px] items-center justify-center gap-[8px] rounded-full bg-surface-tertiary text-[14px] font-bold text-text-primary hover:bg-action-default-hover disabled:opacity-60">
                  <Icon name="printer" size={16} /> {pdfBusy ? 'Preparing PDF…' : 'Export PDF'}
                </button>
                {pdfError && <div role="alert" className="text-[14px] text-error">{pdfError}</div>}
              </div>
            </div>
          </div>
        </div>
      )}

      {showAdd && deck && (
        <DeckAddModal format={deck.formatCode} onAdd={addCard}
          isAdding={(cardId) => lane.busy(`add:${cardId}`)} wasAdded={(cardId) => added.has(cardId)}
          onClose={() => { setShowAdd(false); setAdded(new Set()) }} />
      )}
      {showTest && <TestHandModal deckId={id} onClose={() => setShowTest(false)} />}
      {showExport && <ExportModal deckId={id} onClose={() => setShowExport(false)} />}
      {showBuy && <BuyMissingModal deckId={id} onClose={() => setShowBuy(false)} />}
      {showDelete && deck && (
        <ConfirmModal title="Delete deck" message={`Delete “${deck.name}”? It moves to Recently deleted, where you can restore it.`} confirmLabel="Delete Deck"
          busy={lane.busy('delete')} error={deleteError} onConfirm={deleteDeck}
          onClose={() => { setShowDelete(false); setDeleteError(null) }} />
      )}

      {/* Deck-scoped card sheet, driven by ?card=. Rendered here so opening and
          closing it never unmounts the builder — scroll, filters and tab survive.
          The card must still be in the deck; a stale ?card= (e.g. after a remove)
          simply resolves to nothing and the param is dropped on close. */}
      {sheetCard && (
        <CardSheet
          cardId={sheetCard.cardId}
          ariaLabel={`${sheetCard.name} in this deck`}
          onClose={() => patchSearch({ card: undefined })}
          contextSlot={
            <DeckCardContext
              entries={sheetEntries}
              offending={offending.has(sheetCard.cardId)}
              onSet={(variantId, q) => {
                const row = sheetEntries.find((e) => e.variantId === variantId)
                if (row) setCopies(row, q)
              }}
              // Another printing is a row that does not exist yet: set it to 1.
              onAdd={(variantId) => setCopies({ ...sheetCard, variantId, quantity: 0 }, 1)}
              onPin={(variantId, pinExact) => {
                const row = sheetEntries.find((e) => e.variantId === variantId)
                if (row) pinCard(row, pinExact)
              }}
            />
          }
        />
      )}
    </Content>
  )
}

export { DECK_SEARCH_DEFAULTS }
