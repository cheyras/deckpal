/**
 * Drawing a screen Deck-E composed.
 *
 * The counterpart to `apps/api/src/decke/screens.ts`, and the place its
 * guarantee is cashed in: this is a `switch` over the nine known block kinds,
 * and an unrecognised one renders NOTHING. There is no path here where a string
 * from the model reaches `dangerouslySetInnerHTML`, a `style`, a `className`, a
 * `src` or an `href` — the model chose which components to use and what to put
 * in them, and this file decides what any of that looks like.
 *
 * That is why the palette is small and why it stays small. Every block added
 * here is a new thing the model can express; every prop added is a new thing to
 * be sure about.
 *
 * THE ONE PLACE THAT LOOKS LIKE AN EXCEPTION IS `cardGrid`, AND IT IS NOT ONE.
 * A grid draws real card art now, which means a `src` does eventually get set —
 * but never from anything the model wrote. The model supplies a catalog ID; the
 * app hands that id to its own catalog endpoint and uses the URLs that endpoint
 * returns. The model's string reaches `encodeURIComponent` in a path and stops
 * there. An id that resolves to nothing renders the id as text, which is what
 * this file did for every id before art was wired at all.
 *
 * `apps/web/src/character/host/__tests__/sourceSync.test.ts` is what keeps the
 * switch below and the server's `BLOCK_KINDS` from drifting apart, because
 * `deckpal-web` cannot import `deckpal-api` to share the type.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { CardImage } from '../../components/CardImage'
import { CARD_ASPECT_RATIO_CSS } from '../../lib/cardGeometry'
// SHARED WITH THE APPROVAL CARD, which is the point of it having moved out of
// this file. See `chat/useCardArt.ts`.
import { useCardArt } from './chat/useCardArt'
import { COLLAPSE_LABEL, compactPlan, expandLabel, isDeckOnlyScreen, showingLabel } from './screenCompact'
import { api } from '../../lib/api'
import {
  VERSION_NOTE_MAX, deckSaveChoice, saveDeckFromWidget, saveDeckVersionFromWidget, savedLine,
  type DeckSaved, type WidgetDeck,
} from './chat/deckSave'
import {
  deckDisclosure, deckHeader, nextSaveState, ownershipMark, saveActions, visibleIssues,
  type SaveAction, type SaveState, type SaveTarget,
} from './chat/deckWidgetState'

export type Block = {
  kind: string
  text?: string
  cards?: string[]
  quantities?: number[]
  value?: string
  percent?: number
  tone?: 'neutral' | 'good' | 'warn' | 'bad'
  editable?: boolean
  columns?: string[]
  rows?: string[][]
  left?: Block[]
  right?: Block[]
  name?: string
  format?: string
  total?: number
  legal?: boolean | null
  issues?: string[]
  owned?: number
  missingCostUsd?: number | null
  sections?: Array<{
    title: 'Pokémon' | 'Trainer' | 'Energy' | 'Other'
    count: number
    cards: Array<{ id: string; name: string; quantity: number; owned: number }>
  }>
  ptcgl?: string
  /**
   * deck only: the reader's own deck this list revises, and Deck-E's note for
   * the version. Set by the server's `showDeck` after it checked ownership;
   * no model-authored screen can carry either (see `screens.ts`).
   */
  base?: { id: string; name: string }
  versionNote?: string
}

export type ScreenSpec = { title: string; blocks: Block[] }

/** Semantic tones, mapped to tokens the design system actually defines. */
// A screen's card grid is three or four across the chat panel: ~110 px on a
// phone, ~90 px in the desktop panel. Real numbers so the srcset is chosen for
// the card's actual size (at 1x that is the 150 px `mini`).
const DECKE_GRID_SIZES = '(min-width: 1068px) 90px, 30vw'

const TONE: Record<string, string> = {
  neutral: 'text-text-primary',
  good: 'text-action-primary',
  warn: 'text-text-body',
  bad: 'text-error',
}

/**
 * A SCREEN ARRIVES AS A WIDGET AND OPENS INTO A PANEL.
 *
 * The owner asked for the ad-hoc screen to be presented "first as, like, a
 * little widget inline chat with, like, some actual visuals" — and the renderer
 * had no notion of display size at all. `MAX_BLOCKS = 12` and
 * `SCREEN_CARD_BUDGET = 60` on the server cap how much the model may AUTHOR;
 * nothing capped how much lands in a chat panel at once, so a full-budget answer
 * pushed the conversation off the top of the screen the moment it arrived.
 *
 * The thresholds and every number the control says are in `screenCompact.ts`,
 * where they can be tested. What is decided HERE is the shape of the affordance:
 *
 *  - A REAL BUTTON, with `aria-expanded` and `aria-controls` pointing at the
 *    region it actually governs, and a visible focus ring. A summary/details
 *    would give the semantics for free and take the label with it — the label is
 *    the part carrying the counts, and it has to be the accessible name.
 *  - IT NAMES THE TOTALS, from the spec, never an estimate. "Show all 24 cards"
 *    on a panel that then draws 19 is the kind of small lie that costs a feature
 *    its credibility, and this one is built to be checkable.
 *  - NO MAX-HEIGHT AND NO FADE. The obvious compact treatment is to clip the
 *    whole panel and feather the cut, and it is the wrong one here: it slices
 *    through the middle of a card grid or a table row, so the last thing the
 *    reader sees is half of something. Cutting at block and card boundaries
 *    means everything drawn is drawn whole, and the count says what is missing
 *    rather than the mask hinting at it.
 *  - MOTION IS PER-ELEMENT `motion-safe:`, on the chevron only (X1). There is no
 *    height animation on the expand — the panel is inside a scroll container
 *    whose position is being solved every frame by the transcript, and animating
 *    its height would move every bubble under it while somebody reads.
 */
export function DeckeScreen({
  spec,
  onRemoveCard,
  onResize,
  onDeckSaved,
  onOpenDeck,
}: {
  spec: ScreenSpec
  /** Present only when a block asked to be editable — "that one's wrong". */
  onRemoveCard?: (cardId: string) => void
  /**
   * Say that this panel just changed height.
   *
   * Expanding a screen in the transcript moves every bubble below it, and the
   * transcript decides which of those bubbles are clear of Deck-E by measuring
   * them — a pass it otherwise runs only when a message arrives or the view is
   * scrolled. Without this, expanding leaves the marks it made stale, so a
   * bubble that has just been pushed under his feet keeps its full width until
   * the next scroll nudges it.
   */
  onResize?: () => void
  /** Lets chat remember a one-tap widget save on its next turn. */
  onDeckSaved?: (deck: DeckSaved) => void
  /** Router-neutral handoff; history views intentionally omit it. */
  onOpenDeck?: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const bodyId = useId()
  const plan = compactPlan(spec)
  // Compact is the DEFAULT, not a state someone has to ask for: the first look
  // at a screen is the one that happens in the middle of a conversation.
  const compact = plan.compactable && !expanded
  const blocks = compact ? spec.blocks.slice(0, plan.blockLimit) : spec.blocks
  const cardLimit = compact ? plan.cardLimit : Number.POSITIVE_INFINITY
  const deckOnly = isDeckOnlyScreen(spec)

  // BEFORE PAINT, for the reason the transcript's own scroll pass gives: the
  // attribute this ends up setting is animated by CSS, so re-solving it after
  // the frame has been drawn makes every bubble below slide sideways instead of
  // simply being drawn where it now belongs.
  useLayoutEffect(() => {
    onResize?.()
  }, [expanded, onResize])

  if (deckOnly) {
    return (
      <Block
        block={spec.blocks[0]!}
        onDeckSaved={onDeckSaved}
        onOpenDeck={onOpenDeck}
        onResize={onResize}
      />
    )
  }

  return (
    <section
      aria-label={spec.title}
      className="flex flex-col gap-[12px] rounded-2xl border border-border-default bg-surface-secondary p-[14px]"
    >
      <h3 className="text-[15px] font-semibold text-text-primary">{spec.title}</h3>
      <div id={bodyId} className="flex flex-col gap-[12px]">
        {blocks.map((b, i) => (
          <Block key={i} block={b} cardLimit={cardLimit} onRemoveCard={onRemoveCard} onDeckSaved={onDeckSaved} onOpenDeck={onOpenDeck} onResize={onResize} />
        ))}
      </div>
      {plan.compactable ? (
        <button
          type="button"
          aria-expanded={!compact}
          aria-controls={bodyId}
          onClick={() => setExpanded((v) => !v)}
          className={[
            'flex items-center justify-center gap-[6px] self-stretch rounded-xl',
            'border border-border-default bg-surface-primary px-[10px] py-[7px]',
            'text-[12px] font-semibold text-text-body hover:text-text-primary',
            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2',
            'focus-visible:outline-border-focus',
          ].join(' ')}
        >
          <span>{compact ? expandLabel(plan) : COLLAPSE_LABEL}</span>
          <Icon
            name="chevron-down"
            size={14}
            className={[
              'shrink-0 text-icon-muted motion-safe:transition-transform motion-safe:duration-200',
              compact ? '' : 'rotate-180',
            ].join(' ')}
          />
        </button>
      ) : null}
    </section>
  )
}

/**
 * `dense` is what a block knows about being inside a `group`'s column.
 *
 * It is not a styling hook the model can reach — nothing sets it but the group
 * case below. It exists because half the width of a chat panel at 390px is
 * about 150px, and a three-column card grid in there is six cards the reader
 * cannot identify. Two columns of recognisable art beats three of thumbnails.
 */
function Block({
  block: b,
  dense = false,
  cardLimit = Number.POSITIVE_INFINITY,
  onRemoveCard,
  onDeckSaved,
  onOpenDeck,
  onResize,
}: {
  block: Block
  dense?: boolean
  /** How many cards a grid may draw. `Infinity` once the screen is expanded. */
  cardLimit?: number
  onRemoveCard?: (id: string) => void
  onDeckSaved?: (deck: DeckSaved) => void
  onOpenDeck?: (id: string) => void
  onResize?: () => void
}) {
  switch (b.kind) {
    case 'heading':
      return (
        <h4 className={`font-semibold text-text-primary ${dense ? 'text-[13px]' : 'text-[14px]'}`}>
          {b.text}
        </h4>
      )

    case 'text':
      return <p className="text-[14px] leading-[21px] text-text-body">{b.text}</p>

    case 'cardGrid':
      return (
        <CardGrid block={b} dense={dense} cardLimit={cardLimit} onRemoveCard={onRemoveCard} />
      )

    case 'deck':
      return <DeckWidget block={b} onDeckSaved={onDeckSaved} onOpenDeck={onOpenDeck} onResize={onResize} />

    case 'statTile':
      return (
        <div className="rounded-xl bg-surface-primary px-[12px] py-[10px]">
          <div className="text-[12px] text-text-muted">{b.text}</div>
          <div
            className={`font-bold tabular-nums ${dense ? 'text-[17px]' : 'text-[20px]'} ${TONE[b.tone ?? 'neutral']}`}
          >
            {b.value}
          </div>
        </div>
      )

    case 'progress': {
      const pct = Math.max(0, Math.min(100, b.percent ?? 0))
      return (
        <div className="flex flex-col gap-[6px]">
          {b.text ? <span className="text-[12px] text-text-muted">{b.text}</span> : null}
          <div
            role="progressbar"
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-[8px] w-full overflow-hidden rounded-full bg-surface-primary"
          >
            <div className="h-full rounded-full bg-action-primary" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )
    }

    case 'status':
      return (
        <p className={`text-[13px] leading-[20px] ${TONE[b.tone ?? 'neutral']}`}>{b.text}</p>
      )

    case 'empty':
      return (
        <p className="py-[8px] text-center text-[13px] text-text-muted">{b.text}</p>
      )

    case 'table': {
      // The first column is the row label and the rest are figures, which is
      // what "rows and columns of figures" means in practice — "Set / Owned /
      // Total". So column one is left-aligned prose and every other column is
      // right-aligned and tabular, and the model gets that for free by putting
      // the label first rather than by being asked to specify alignment. It has
      // no way to specify alignment, which is the point.
      const columns = b.columns ?? []
      return (
        <div className="flex flex-col gap-[6px]">
          {b.text ? <span className="text-[12px] text-text-muted">{b.text}</span> : null}
          <div className="-mx-[4px] overflow-x-auto px-[4px]">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {columns.map((c, i) => (
                    <th
                      key={i}
                      scope="col"
                      className={`whitespace-nowrap border-b border-border-default px-[8px] py-[6px] text-[11px] font-semibold uppercase tracking-wide text-text-muted ${
                        i === 0 ? 'text-left' : 'text-right'
                      }`}
                    >
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(b.rows ?? []).map((row, ri) => (
                  <tr key={ri} className="border-b border-border-default/40 last:border-0">
                    {row.map((cell, ci) => (
                      <td
                        key={ci}
                        className={`px-[8px] py-[6px] ${
                          ci === 0
                            ? 'text-left text-text-body'
                            : 'text-right font-medium tabular-nums text-text-primary'
                        }`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )
    }

    case 'group':
      // TWO COLUMNS AT EVERY WIDTH, INCLUDING 390px. The temptation is to stack
      // them on a phone like every other two-column layout in this app, and it
      // is wrong here: a group is the block whose whole meaning is "these two
      // things, next to each other". Stacked, it is indistinguishable from four
      // blocks in a row, and the comparison the model was making is gone. So
      // the columns stay and the contents get `dense` instead.
      //
      // A group nested inside a group renders nothing. The server's schema
      // cannot express one, so this only fires for a block that arrived without
      // being validated — the same second-half-of-the-rule as `default` below.
      return dense ? null : (
        <div className="flex flex-col gap-[8px]">
          {b.text ? <span className="text-[12px] text-text-muted">{b.text}</span> : null}
          <div className="grid grid-cols-2 gap-[10px]">
            {(['left', 'right'] as const).map((side) => (
              <div key={side} className="flex min-w-0 flex-col gap-[8px]">
                {(b[side] ?? []).map((inner, i) => (
                  <Block
                    key={i}
                    block={inner}
                    dense
                    cardLimit={cardLimit}
                    onRemoveCard={onRemoveCard}
                    onDeckSaved={onDeckSaved}
                    onOpenDeck={onOpenDeck}
                    onResize={onResize}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      )

    default:
      // UNKNOWN KINDS RENDER NOTHING. The server drops them with a reason
      // before they get here; this is the second half of the same rule, so a
      // block that somehow arrives unvalidated still cannot draw anything.
      return null
  }
}

/** The saved-list widget is intentionally a block, so it remains in chat history. */
function DeckWidget({
  block,
  onDeckSaved,
  onOpenDeck,
  onResize,
}: {
  block: Block
  onDeckSaved?: (deck: DeckSaved) => void
  onOpenDeck?: (id: string) => void
  onResize?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [issuesOpen, setIssuesOpen] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState<DeckSaved | null>(null)
  // A revision of a deck the reader owns saves as that deck's next version
  // first; a brand-new deck keeps its one button. See `deckSaveChoice`.
  const choice = deckSaveChoice(block)
  const [note, setNote] = useState(choice.kind === 'version' ? choice.note : '')
  const [active, setActive] = useState<SaveTarget | null>(null)
  const noteId = useId()
  const actionsRef = useRef<HTMLDivElement>(null)
  const openRef = useRef<HTMLButtonElement>(null)
  const [focusOpen, setFocusOpen] = useState(false)
  const total = block.total ?? 0
  const header = deckHeader({
    total,
    legal: block.legal ?? null,
    owned: block.owned ?? 0,
    missingCostUsd: block.missingCostUsd ?? null,
  })
  const issues = block.issues ?? []
  const issueList = visibleIssues(issues)
  const allSections = block.sections ?? []
  const disclosure = deckDisclosure(allSections, total, expanded)
  const sections = allSections.slice(0, disclosure.sectionLimit)

  useLayoutEffect(() => {
    onResize?.()
  }, [expanded, saved, saveError, onResize])

  // The button pressed is replaced by "Open in deck builder"; a keyboard reader
  // keeps their place on it instead of being dropped back to the page.
  useEffect(() => {
    if (saved && focusOpen) openRef.current?.focus()
  }, [saved, focusOpen])

  async function copyList() {
    if (!block.ptcgl || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(block.ptcgl)
      setCopyState('copied')
      window.setTimeout(() => setCopyState('idle'), 1600)
    } catch {
      // Clipboard permission is a browser concern; keeping the deck visible is
      // more useful than replacing it with a transient failure message.
    }
  }

  async function save(target: SaveTarget) {
    if (saveState === 'saving' || saveState === 'saved') return
    if (saveState === 'error') setSaveState(nextSaveState(saveState, 'retry'))
    const hadFocus = !!actionsRef.current?.contains(document.activeElement)
    setSaveError(null)
    setActive(target)
    setSaveState('saving')
    const result = target === 'version'
      ? await saveDeckVersionFromWidget(block as WidgetDeck, note, api)
      : await saveDeckFromWidget(block as WidgetDeck, api)
    if (!result.ok) {
      setSaveState('error')
      setSaveError(result.message)
      return
    }
    const { ok: _ok, ...deck } = result
    setSaveState('saved')
    setFocusOpen(hadFocus)
    setSaved(deck)
    onDeckSaved?.(deck)
  }

  const actions = saveActions(choice.kind, saveState, active)
  const actionButton = (action: SaveAction) => (
    <button
      key={action.target}
      type="button"
      disabled={saveState === 'saving'}
      onClick={() => void save(action.target)}
      className={action.primary
        ? `rounded-lg bg-action-primary px-[10px] py-[7px] text-[12px] font-semibold text-action-primary-foreground disabled:opacity-60 ${FOCUS_RING}`
        : `rounded-md px-[2px] py-[7px] text-[12px] font-semibold text-text-muted underline-offset-[3px] hover:text-text-primary hover:underline disabled:opacity-60 ${FOCUS_RING}`}
    >
      {action.label}
    </button>
  )

  return (
    <div data-decke-deck className="flex flex-col gap-[10px] rounded-xl border border-border-default bg-surface-primary p-[12px]">
      <div className="flex flex-wrap items-center gap-[6px]">
        <h4 className="mr-auto font-display text-[16px] font-bold text-text-primary">{block.name ?? 'Deck idea'}</h4>
        <DeckChip tone="neutral">{block.format ?? 'standard'}</DeckChip>
        <DeckChip tone={header.countTone}>{header.count}</DeckChip>
        <DeckChip tone={header.legalityTone}>{header.legality}</DeckChip>
      </div>
      <p className="text-[12px] tabular-nums text-text-muted">{header.ownership}</p>

      {issueList.visible.length ? (
        <div className="flex flex-col gap-[4px]" aria-label="Deck issues">
          {(issuesOpen ? issues : issueList.visible).map((issue, index) => (
            <p key={`${issue}-${index}`} className="flex gap-[5px] text-[12px] leading-[17px] text-text-body">
              <Icon name="alert" size={13} className="mt-[2px] shrink-0 text-icon-muted" />{issue}
            </p>
          ))}
          {issueList.hidden ? (
            <button type="button" onClick={() => setIssuesOpen((open) => !open)} className="self-start text-[12px] font-semibold text-text-muted hover:text-text-primary">
              {issuesOpen ? 'Show fewer issues' : `+${issueList.hidden} more`}
            </button>
          ) : null}
        </div>
      ) : null}

      {sections.map((section) => (
        <DeckSection key={section.title} section={section} cardLimit={disclosure.cardLimit} />
      ))}

      {disclosure.compactable ? (
        <button
          type="button"
          aria-expanded={!disclosure.compact}
          onClick={() => setExpanded((value) => !value)}
          className="flex items-center justify-center gap-[6px] rounded-xl border border-border-default bg-surface-secondary px-[10px] py-[7px] text-[12px] font-semibold text-text-body hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          <span>{disclosure.label}</span>
          <Icon name="chevron-down" size={14} className={`shrink-0 text-icon-muted motion-safe:transition-transform motion-safe:duration-200 ${disclosure.compact ? '' : 'rotate-180'}`} />
        </button>
      ) : null}

      <div className="flex flex-col gap-[8px] border-t border-border-default pt-[10px]">
        {choice.kind === 'version' && !saved ? (
          <>
            <p className="text-[12px] leading-[17px] text-text-muted">
              Saves as the next version of{' '}
              <span className="font-semibold text-text-primary">{choice.base.name}</span>, keeping its history and battle logs.
            </p>
            <label htmlFor={noteId} className="text-[12px] font-semibold text-text-secondary">
              Version note <span className="font-normal text-text-muted">Optional</span>
            </label>
            <input
              id={noteId}
              type="text"
              value={note}
              maxLength={VERSION_NOTE_MAX}
              disabled={saveState === 'saving'}
              onChange={(event) => setNote(event.target.value)}
              placeholder="What changed, and why"
              className={`w-full min-w-0 rounded-lg border border-border-default bg-surface-primary px-[10px] py-[7px] text-[13px] text-text-primary placeholder:text-text-muted disabled:opacity-60 ${FOCUS_RING}`}
            />
          </>
        ) : null}
        {saved?.version ? (
          <p role="status" className="text-[12px] leading-[17px] text-text-body">{savedLine(saved)}</p>
        ) : null}
        <div ref={actionsRef} className="flex flex-wrap items-center gap-[8px]">
          {saved ? (
            onOpenDeck ? (
              <button ref={openRef} type="button" onClick={() => onOpenDeck(saved.id)} className={`rounded-lg bg-action-primary px-[10px] py-[7px] text-[12px] font-semibold text-action-primary-foreground ${FOCUS_RING}`}>
                Open in deck builder
              </button>
            ) : saved.version ? null : (
              <span className="self-center text-[12px] text-text-muted">Saved to your decks</span>
            )
          ) : actions.filter((action) => action.primary).map(actionButton)}
          <button type="button" disabled={!block.ptcgl} onClick={() => void copyList()} className={`rounded-lg border border-border-default px-[10px] py-[7px] text-[12px] font-semibold text-text-body disabled:opacity-50 ${FOCUS_RING}`}>
            {copyState === 'copied' ? 'Copied' : 'Copy list'}
          </button>
          {saved ? null : actions.filter((action) => !action.primary).map(actionButton)}
        </div>
      </div>
      {saveError ? <p role="alert" className="text-[12px] text-error">{saveError}</p> : null}
    </div>
  )
}

/** The keyboard ring every control in the widget shares, as the expand control above draws it. */
const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

function DeckChip({ tone, children }: { tone: 'neutral' | 'good' | 'warn' | 'bad'; children: string }) {
  const colours = {
    neutral: 'bg-surface-secondary text-text-muted',
    good: 'bg-action-primary/15 text-action-primary',
    warn: 'bg-surface-secondary text-text-body',
    bad: 'bg-error/15 text-error',
  }
  return <span className={`rounded-full px-[7px] py-[3px] text-[11px] font-semibold ${colours[tone]}`}>{children}</span>
}

function DeckSection({ section, cardLimit }: { section: NonNullable<Block['sections']>[number]; cardLimit: number }) {
  const cards = Number.isFinite(cardLimit) ? section.cards.slice(0, cardLimit) : section.cards
  const art = useCardArt(cards.map((card) => card.id))
  return (
    <div className="flex flex-col gap-[6px]">
      <h5 className="text-[12px] font-semibold text-text-secondary">{section.title} · {section.count}</h5>
      <ul className="grid grid-cols-3 gap-[8px] nav:grid-cols-4">
        {cards.map((card) => {
          const found = art[card.id]
          const mark = ownershipMark(card.owned, card.quantity)
          return (
            <li key={card.id} className={`relative ${mark.kind === 'missing' ? 'opacity-55' : ''}`}>
              {found ? <CardImage low={found.front} high={found.frontLarge ?? found.front} alt={card.name} radius={6} sizes={DECKE_GRID_SIZES} /> : (
                <div className="flex w-full items-center justify-center rounded-md bg-surface-secondary p-[6px] text-center" style={{ aspectRatio: CARD_ASPECT_RATIO_CSS }}>
                  <span className="text-[10px] leading-[14px] text-text-body">{card.name}</span>
                </div>
              )}
              <span className="absolute bottom-[3px] right-[3px] rounded-full bg-surface-primary/90 px-[5px] text-[10px] font-bold text-text-primary">×{card.quantity}</span>
              <span aria-label={mark.label} className="absolute bottom-[3px] left-[3px] rounded-full bg-surface-primary/90 px-[4px] text-[10px] font-semibold text-text-primary">{mark.text}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * A grid of the user's actual cards.
 *
 * WHAT THIS USED TO DO, AND WHY IT STOPPED. It rendered the raw catalog id in
 * monospace, with a note saying that was honest and could not become a way for a
 * model-supplied string to reach a `src`. That was the right call while Deck-E
 * had no data tools at all and every id in a grid was one he had invented. Now
 * that the ids come out of the catalog he just read, a grid of ids is a grid of
 * ids where the answer was a grid of cards.
 *
 * THE RESOLUTION IS THE SAFE HALF OF THE OLD ARGUMENT, KEPT. `artForIds` is the
 * character's one module that knows the catalog exists; it calls `GET /cards/:id`
 * and reads `images.low`/`images.high` off the RESPONSE. The model's string is
 * only ever a path segment, and the URLs that end up in `src` are the app's own.
 * There is no arrangement of characters a model can put in `cards` that becomes
 * a URL here — the worst it can do is name a card that does not exist.
 *
 * WHICH IS THE OTHER HALF. An id that does not resolve keeps the old rendering:
 * the id, in monospace, in the box. Not a broken image, not a silently dropped
 * slot — dropping would shift every later card into the wrong place, and a card
 * he named that the catalog does not have is a fact worth showing the reader.
 */
function CardGrid({
  block: b,
  dense,
  cardLimit,
  onRemoveCard,
}: {
  block: Block
  dense: boolean
  cardLimit: number
  onRemoveCard?: (id: string) => void
}) {
  const all = b.cards ?? []
  // THE ART REQUEST FOLLOWS THE CUT. Asking the catalog for fifty-four cards
  // whose thumbnails are not being drawn is fifty-four requests spent on
  // something nobody is looking at, on the surface most likely to be opened on
  // a phone. Expanding asks for the rest, once, and `artForId` memoises per id
  // so the six already in hand are not asked for twice.
  const ids = Number.isFinite(cardLimit) ? all.slice(0, cardLimit) : all
  const art = useCardArt(ids)
  const caption = showingLabel(ids.length, all.length)
  return (
    <div className="flex flex-col gap-[6px]">
      {b.text ? <span className="text-[12px] text-text-muted">{b.text}</span> : null}
      <ul className={`grid gap-[8px] ${dense ? 'grid-cols-2' : 'grid-cols-3 nav:grid-cols-4'}`}>
        {ids.map((id, i) => {
          // `undefined` is "still asking", `null` is "asked, and there is no
          // such card". They must look different or a slow network is
          // indistinguishable from a hallucinated card id.
          const found = art[id]
          return (
            <li key={`${id}-${i}`} className="relative">
              {found ? (
                <CardImage
                  low={found.front}
                  high={found.frontLarge ?? found.front}
                  alt={found.name ?? id}
                  radius={6}
                  sizes={DECKE_GRID_SIZES}
                />
              ) : (
                <div
                  className="flex w-full items-center justify-center rounded-md bg-surface-primary p-[6px] text-center"
                  style={{ aspectRatio: CARD_ASPECT_RATIO_CSS }}
                >
                  {found === null ? (
                    <span className="font-mono text-[10px] leading-[14px] break-words text-text-body">
                      {id}
                    </span>
                  ) : null}
                </div>
              )}
              {b.quantities?.[i] && b.quantities[i] > 1 ? (
                <span className="absolute bottom-[4px] right-[4px] rounded-full bg-surface-secondary px-[6px] text-[11px] font-bold text-text-primary">
                  ×{b.quantities[i]}
                </span>
              ) : null}
              {b.editable && onRemoveCard ? (
                <button
                  type="button"
                  aria-label={`Remove ${id}`}
                  onClick={() => onRemoveCard(id)}
                  className="absolute right-[2px] top-[2px] flex h-[22px] w-[22px] items-center justify-center rounded-full bg-surface-secondary text-icon-muted hover:text-icon-hover"
                >
                  <Icon name="close" size={12} />
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
      {/*
        THE COUNT SITS ON THE GRID, not only on the expand control.

        The control at the foot of the screen says what pressing it would add;
        this says what the reader is looking at right now, next to the thing it
        is counting. Both numbers come from the same array — `ids.length` is what
        was drawn and `all.length` is what the spec holds — so there is no
        arrangement of props under which this line and the grid above it
        disagree. `showingLabel` returns null when nothing is cut, because a
        count that also appears on complete grids is a count nobody reads.
      */}
      {caption ? (
        <span className="text-[11px] tabular-nums text-text-muted">{caption}</span>
      ) : null}
    </div>
  )
}

