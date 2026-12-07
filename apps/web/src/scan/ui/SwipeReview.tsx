// Card-by-card review — Tinder-like, per the owner's direction: one entry at
// a time, swipe right to confirm, swipe left to change the card (never a silent
// delete). Pointer events drive a real drag with rotation; `prefers-reduced-
// motion` swaps the drag for the plain buttons; desktop gets ArrowLeft/
// ArrowRight.
//
// ── THE DEFAULT VERIFY VIEW, AND A PLACE TO FIX THINGS (owner, 2026-12-06) ──
//
// "I just want to make sure that they are able to make the changes they need on
// that swipe view, rather than it just being, you know, yes, that's correct, or
// no, that's not." So every card here can be changed (the list's own picker,
// alternates and catalogue search: `AlternatesPopover`), given its printing,
// its quantity, removed, or confirmed — the same handlers the list row calls.
//
// And the card is shown TWICE, side by side: the reader's own capture and the
// catalog image it was named as, each with a magnified callout of the printed
// collector number in its corner ("so they can look at both and say, yeah,
// that's obviously the right one, without having to go back through their
// cards physically"). The crop arithmetic and the walk order are compare.ts.
//
// THE WALK: every card, in scan order (`swipeQueue`), not only the ones that
// need attention. The stack always reviews `queue[0]` — the first card not yet
// confirmed — so there is no separate index to keep in sync with corrections
// and removals happening elsewhere.
//
// ── THE STACK IS ONE KEYED LIST (owner session 2026-11-26) ──────────────────
//
// It used to be a front card keyed by entry plus an unkeyed "peek" behind it.
// Confirming flung the front card off screen, then CANCELLED the animation,
// which drops its fill, so the node snapped back to wherever the drag had left
// it (the right edge, at full opacity) before React swapped in the next entry
// at centre, with no entrance. The owner saw the card he had just swiped come
// back in from the right: "very disorienting ... it almost made me unconfident
// in what I was seeing".
//
// Now the top STACK_DEPTH cards are one list keyed by entry id, each placed by
// its depth (DEPTH_POSE). A confirmed card leaves on a layer of its own
// (`LeavingCard`) that flies off and is removed without ever being cancelled,
// and the moment it goes the card behind it, the SAME DOM node, is promoted:
// it grows from the peek pose into the front while the old one is still in
// flight. "Change" opens the picker in place of the front card.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { CardImage } from '../../components/CardImage'
import { RarityMark } from '../../components/RarityMark'
import { Icon } from '../../components/Icon'
import { directArtUrl } from '../../lib/cardArt'
import { CARD_ASPECT_RATIO, CARD_ASPECT_RATIO_CSS } from '../../lib/cardGeometry'
import { fmtNumber } from '../../lib/format'
import type { ScanMatch } from '../../lib/api'
import { AlternatesPopover } from './AlternatesPopover'
import {
  CAPTURE_NUMBER_REGION,
  CATALOG_NUMBER_REGION,
  magnify,
  numberCorners,
  readCaption,
  swipeQueue,
  type NumberCorner,
  type Region,
} from './compare'
import { needsPrinting, type RunningOwned } from './feed'
import { ocrHintLabel } from './identity'
import { EASE, prefersReducedMotion, springBack } from './motion'
import type { FeedEntry } from './types'

const SWIPE_THRESHOLD = 110
/** How many cards of the queue are on the table: the front one, the one behind
 *  it, and one more waiting invisibly so it fades in rather than pops. */
const STACK_DEPTH = 3
/** Where a card sits at each depth. The last is invisible: it is the pose a
 *  card arrives from. */
const DEPTH_POSE: ReadonlyArray<{ transform: string; opacity: number }> = [
  { transform: 'none', opacity: 1 },
  { transform: 'translateY(12px) scale(0.95)', opacity: 0.6 },
  { transform: 'translateY(22px) scale(0.9)', opacity: 0 },
]
/** The card behind growing into the front, while the confirmed one flies. */
const PROMOTE_MS = 280
const LEAVE_MS = 300
/** The widest a card gets: two card images side by side and their callouts. */
const CARD_MAX_W = 'max-w-[440px]'
/** The name and set rows under the images. */
const FACE_INFO_PX = 60
/**
 * The image row's height, against the stack box (the nearest size container):
 * what two card images need at the box's width — two halves less padding and
 * gap, over the card's aspect, plus the label row and top padding — capped at
 * what the box has left over the info rows (and the card's 2 px of border).
 */
const COMPARE_HEIGHT = `min(calc(100cqh - ${FACE_INFO_PX + 2}px), calc((100cqw - 20px) / 2 / ${CARD_ASPECT_RATIO} + 22px))`

interface Leaving {
  key: number
  entry: FeedEntry
  owned: RunningOwned | undefined
  dir: -1 | 1
  /** Where the card was when it was let go: the drag's transform, or none. */
  from: string
}

export function SwipeReview({
  entries,
  owned,
  onQuantityChange,
  onVariantChange,
  onConfirm,
  onCorrect,
  onSkip,
  onRemove,
  onDiscard,
  onOpenReject,
  onRetryPrintings,
  onPickerOpenChange,
  onOpenDetail,
  scrollToId,
  scrollSignal,
}: {
  /** The WHOLE feed, any order — swipe review walks it in scan order
   *  (compare.ts `swipeQueue`) and counts "3 of 12" over all of it. */
  entries: FeedEntry[]
  /** Each row's owned count with the earlier copies in this scan counted
   *  (feed.ts runningOwned, over the feed in scan order). */
  owned?: ReadonlyMap<string, RunningOwned>
  onQuantityChange: (id: string, quantity: number) => void
  onVariantChange: (id: string, variantId: number) => void
  /** Swipe right / press → or the confirm button: mark this row verified. */
  onConfirm: (id: string) => void
  /** A card was picked in the change picker: rename the row. It stays in front
   *  of the reader, who still picks its printing and confirms it. */
  onCorrect: (id: string, match: ScanMatch) => void
  /** "Leave it flagged" from the picker — leaves the row exactly as it was
   *  (never verified), just advances the queue. */
  onSkip: (id: string) => void
  /** Remove the row (undoable, the list's own remove). */
  onRemove: (id: string) => void
  /** "Discard and retake" on a row that is still a question (Scan.tsx
   *  discardEntry); falls back to `onRemove`. */
  onDiscard?: (entry: FeedEntry) => void
  /** "Not this card?" on an open-family row. */
  onOpenReject?: (id: string) => void
  /** A named row whose printings failed to load: try again. */
  onRetryPrintings?: (cardId: string) => void
  onPickerOpenChange?: (id: string, open: boolean) => void
  onOpenDetail: (cardId: string) => void
  /** "Pick printings for N cards" asks to be taken to this row: it comes to the
   *  front, wherever it is in the walk. */
  scrollToId?: string | null
  scrollSignal?: number
}) {
  const total = entries.length
  const verifiedCount = entries.filter((e) => e.verified).length
  // "Leave it flagged" must ADVANCE past a card without marking it verified —
  // it is still genuinely unresolved. A queue derived purely from `!verified`
  // would keep re-surfacing that same card forever, so deferrals are tracked
  // locally (this component's own session, not the shared `FeedEntry` — a
  // fresh swipe-review pass is supposed to offer a deferred card again).
  const [deferredIds, setDeferredIds] = useState<Set<string>>(new Set())
  // The row the Add bar sent the reader to, brought to the front.
  const [frontId, setFrontId] = useState<string | null>(null)
  const lastSignal = useRef(scrollSignal)
  useEffect(() => {
    if (scrollSignal === lastSignal.current) return
    lastSignal.current = scrollSignal
    if (scrollToId) setFrontId(scrollToId)
  }, [scrollToId, scrollSignal])
  const queue = useMemo(() => swipeQueue(entries, deferredIds, frontId), [entries, deferredIds, frontId])
  const current = queue[0]
  const stack = queue.slice(0, STACK_DEPTH)
  // The picker belongs to ONE card. Derived, not reset in an effect: the effect
  // ran a render late, so the next card showed the previous card's picker for a
  // frame.
  const [pickingId, setPickingId] = useState<string | null>(null)
  const phase: 'card' | 'picking' = current && pickingId === current.id ? 'picking' : 'card'
  const reduced = prefersReducedMotion()
  const setPicking = useCallback(
    (id: string | null) => {
      setPickingId((was) => {
        if (was && was !== id) onPickerOpenChange?.(was, false)
        if (id && id !== was) onPickerOpenChange?.(id, true)
        return id
      })
    },
    [onPickerOpenChange],
  )

  const cardRef = useRef<HTMLDivElement | null>(null)
  const likeRef = useRef<HTMLDivElement>(null)
  const nopeRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const dragState = useRef<{ dragging: boolean; startX: number; startY: number; pointerId: number } | null>(null)
  const [leaving, setLeaving] = useState<Leaving[]>([])
  const leaveSeq = useRef(0)

  const resolve = useCallback(
    (dir: -1 | 1) => {
      if (!current) return
      // A "needs attention" row has no identified card to confirm — swiping
      // right on one would mark it `verified` with `cardId` still null, which
      // reads as resolved in the list but still cannot commit. Route EITHER
      // direction to the picker for it; only a matched row's right-swipe
      // actually confirms.
      // A card whose printing is not picked is not confirmed by a swipe
      // (2026-12-05, Add waits for every printing): the card springs back and
      // its printing select is brought forward.
      if (dir === 1 && current.matched && needsPrinting(current)) {
        if (cardRef.current) cardRef.current.style.transform = ''
        const sel = controlsRef.current?.querySelector<HTMLElement>('select, [data-swipe-printing] button')
        sel?.focus()
        sel?.animate?.([{ boxShadow: '0 0 0 3px var(--color-action-primary, #0cf)' }, { boxShadow: 'none' }], { duration: 900 })
        return
      }
      if (dir === 1 && current.matched) {
        const from = cardRef.current?.style.transform || 'none'
        setLeaving((l) => [...l, { key: ++leaveSeq.current, entry: current, owned: owned?.get(current.id), dir, from }])
        if (frontId === current.id) setFrontId(null)
        onConfirm(current.id)
        return
      }
      if (cardRef.current) cardRef.current.style.transform = ''
      setPicking(current.id)
    },
    [current, owned, onConfirm, frontId, setPicking],
  )

  // ── depth changes animate: the card behind grows into the front ──────────
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const lastDepth = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const seen = new Map<string, number>()
    stack.forEach((e, depth) => {
      seen.set(e.id, depth)
      const el = nodes.current.get(e.id)
      const was = lastDepth.current.get(e.id)
      if (!el || reduced || was === depth) return
      // A card new to the table arrives from the invisible pose behind the
      // stack (and one arriving AT that pose has nothing to animate); a card
      // moving up animates from the pose it held.
      if (was === undefined && depth === STACK_DEPTH - 1) return
      const from = DEPTH_POSE[Math.min(was ?? STACK_DEPTH - 1, STACK_DEPTH - 1)]!
      el.animate([from, DEPTH_POSE[depth]!], { duration: PROMOTE_MS, easing: EASE.spring })
    })
    lastDepth.current = seen
  })

  // ── drag (pointer events — one code path for mouse, touch, pen) ──────────
  const onPointerDown = (e: React.PointerEvent) => {
    const el = cardRef.current
    if (reduced || !el) return
    // A drag takes the card from wherever it is, including mid-promotion or
    // mid-spring-back: an animation left running would override the finger.
    for (const a of el.getAnimations?.() ?? []) a.cancel()
    el.setPointerCapture(e.pointerId)
    dragState.current = { dragging: true, startX: e.clientX, startY: e.clientY, pointerId: e.pointerId }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const ds = dragState.current
    if (!ds?.dragging || !cardRef.current) return
    const dx = e.clientX - ds.startX
    const dy = (e.clientY - ds.startY) * 0.15
    const rot = dx / 18
    cardRef.current.style.transform = `translate(${dx}px, ${dy}px) rotate(${rot}deg)`
    const t = Math.max(-1, Math.min(1, dx / SWIPE_THRESHOLD))
    if (likeRef.current) likeRef.current.style.opacity = String(Math.max(0, t))
    if (nopeRef.current) nopeRef.current.style.opacity = String(Math.max(0, -t))
  }
  const endDrag = (e: React.PointerEvent) => {
    const ds = dragState.current
    if (!ds?.dragging || !cardRef.current) return
    dragState.current = null
    cardRef.current.releasePointerCapture(e.pointerId)
    const dx = e.clientX - ds.startX
    if (likeRef.current) likeRef.current.style.opacity = '0'
    if (nopeRef.current) nopeRef.current.style.opacity = '0'
    if (Math.abs(dx) > SWIPE_THRESHOLD) resolve(dx > 0 ? 1 : -1)
    else void springBack(cardRef.current)
  }

  // ── keyboard (desktop) — arrows act on the CURRENT card only while its
  //    front face is showing; the picker has its own key handling. ──
  useEffect(() => {
    if (!current || phase !== 'card') return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'SELECT' || t.tagName === 'INPUT')) return
      if (e.key === 'ArrowRight') resolve(1)
      else if (e.key === 'ArrowLeft') resolve(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, phase, resolve])

  const leavingLayer = leaving.map((l) => (
    <LeavingCard key={`leaving-${l.key}`} item={l} onDone={() => setLeaving((xs) => xs.filter((x) => x.key !== l.key))} />
  ))

  if (!current) {
    return (
      <div className="relative flex flex-1 flex-col items-center justify-center gap-[10px] px-[24px] text-center">
        {leavingLayer}
        <Icon name="check-circle" size={36} className="text-change-positive" />
        <div className="text-[16px] font-bold text-text-primary">All caught up</div>
        <div className="text-[13px] text-text-muted">
          {verifiedCount} of {total} confirmed. Switch to the list to double-check anything, or add them to your
          collection below.
        </div>
      </div>
    )
  }

  const unresolved = !current.matched
  const removeCurrent = () => {
    if (pickingId) setPicking(null)
    if (frontId === current.id) setFrontId(null)
    if (unresolved && onDiscard) onDiscard(current)
    else onRemove(current.id)
  }

  return (
    <div data-swipe-review className="flex min-h-0 flex-1 flex-col gap-[8px] overflow-hidden px-[12px] pb-[8px] pt-[8px]">
      <div className="flex items-center justify-center gap-[8px]">
        <div className="h-[4px] w-full max-w-[220px] overflow-hidden rounded-full bg-surface-tertiary">
          <div
            // scaleX, not width: a width transition re-lays-out the bar every frame.
            className="h-full w-full origin-left rounded-full bg-action-primary transition-transform duration-300"
            style={{ transform: `scaleX(${verifiedCount / Math.max(1, total)})` }}
          />
        </div>
        <span data-swipe-progress className="shrink-0 text-[12px] font-bold tabular-nums text-text-muted">
          {Math.min(verifiedCount + 1, total)} of {total}
        </span>
      </div>

      <div className="relative min-h-0 flex-1">
        {stack.map((e, depth) => {
          const front = depth === 0
          const live = front && phase === 'card'
          return (
            <div
              key={e.id}
              ref={(el) => {
                if (el) nodes.current.set(e.id, el)
                else nodes.current.delete(e.id)
                if (front) cardRef.current = el
              }}
              data-swipe-card={front ? 'front' : 'behind'}
              data-row-id={e.id}
              onPointerDown={live ? onPointerDown : undefined}
              onPointerMove={live ? onPointerMove : undefined}
              onPointerUp={live ? endDrag : undefined}
              onPointerCancel={live ? endDrag : undefined}
              // A mouse drag on the card's <img> otherwise starts the browser's
              // native image drag, which cancels the pointer after one move: the
              // swipe never got past a few pixels with a mouse.
              onDragStart={(ev) => ev.preventDefault()}
              aria-hidden={!front || undefined}
              className={`absolute inset-0 mx-auto flex ${CARD_MAX_W} flex-col justify-end select-none ${front ? 'touch-none' : 'pointer-events-none'}`}
              // The card's size is worked out against this box (SwipeCardFace).
              style={{ ...DEPTH_POSE[depth], zIndex: STACK_DEPTH - depth, willChange: 'transform', containerType: 'size' }}
            >
              <div className="relative w-full">
                <SwipeCardFace entry={e} owned={owned?.get(e.id)} onOpenDetail={front ? onOpenDetail : undefined} />
                {front && (
                  <>
                    <div
                      ref={likeRef}
                      className="pointer-events-none absolute left-[16px] top-[16px] z-10 rotate-[-14deg] rounded-lg border-[3px] border-change-positive bg-surface-secondary/80 px-[10px] py-[3px] text-[18px] font-black uppercase tracking-wider text-change-positive opacity-0"
                    >
                      Confirm
                    </div>
                    <div
                      ref={nopeRef}
                      className="pointer-events-none absolute right-[16px] top-[16px] z-10 rotate-[14deg] rounded-lg border-[3px] border-error bg-surface-secondary/80 px-[10px] py-[3px] text-[18px] font-black uppercase tracking-wider text-error opacity-0"
                    >
                      Change
                    </div>
                  </>
                )}
              </div>
              {front && phase === 'picking' && (
                <SwipePicker
                  entry={e}
                  onPick={(m) => {
                    setPicking(null)
                    onCorrect(e.id, m)
                  }}
                  onClose={() => setPicking(null)}
                  onSkip={() => {
                    setPicking(null)
                    if (frontId === e.id) setFrontId(null)
                    setDeferredIds((prev) => new Set(prev).add(e.id))
                    onSkip(e.id)
                  }}
                  onDiscard={removeCurrent}
                  onOpenReject={
                    onOpenReject
                      ? () => {
                          setPicking(null)
                          onOpenReject(e.id)
                        }
                      : undefined
                  }
                />
              )}
            </div>
          )
        })}
        {leavingLayer}
      </div>

      {/* Always laid out, so the card above never resizes as the picker comes
          and goes. */}
      <div
        ref={controlsRef}
        data-swipe-controls
        className={`flex shrink-0 flex-col gap-[8px] ${phase === 'card' ? '' : 'invisible'}`}
        aria-hidden={phase !== 'card' || undefined}
      >
        <div className="flex min-h-[34px] items-center justify-center">
          <PrintingAndQuantity
            entry={current}
            onQuantityChange={onQuantityChange}
            onVariantChange={onVariantChange}
            onRetryPrintings={onRetryPrintings}
          />
        </div>
        <div className="flex items-start justify-center gap-[22px]">
          <ActionButton label={unresolved ? 'Discard' : 'Remove'} icon="close" tone="muted" size={44} onClick={removeCurrent} />
          <ActionButton
            label={unresolved ? 'Pick card' : 'Change'}
            ariaLabel={unresolved ? 'Pick the card' : 'Change card'}
            icon="shuffle"
            tone="warning"
            size={56}
            onClick={() => resolve(-1)}
          />
          <ActionButton
            label="Confirm"
            ariaLabel="Confirm card"
            icon="check"
            tone={unresolved || needsPrinting(current) ? 'muted' : 'positive'}
            size={56}
            onClick={() => resolve(1)}
          />
        </div>
      </div>
    </div>
  )
}

function ActionButton({
  label,
  ariaLabel,
  icon,
  tone,
  size,
  onClick,
}: {
  label: string
  ariaLabel?: string
  icon: 'close' | 'shuffle' | 'check'
  tone: 'muted' | 'warning' | 'positive'
  size: 44 | 56
  onClick: () => void
}) {
  const ring =
    tone === 'positive'
      ? 'border-change-positive text-change-positive hover:bg-change-positive/10'
      : tone === 'warning'
        ? 'border-warning text-warning hover:bg-warning/10'
        : 'border-border-default text-text-secondary hover:bg-surface-tertiary'
  return (
    <div className="flex w-[64px] flex-col items-center gap-[3px]" style={size === 44 ? { paddingTop: 6 } : undefined}>
      <button
        type="button"
        aria-label={ariaLabel ?? label}
        onClick={onClick}
        className={`flex items-center justify-center rounded-full border-2 ${ring}`}
        style={{ width: size, height: size }}
      >
        <Icon name={icon} size={size === 56 ? 24 : 18} />
      </button>
      <span aria-hidden className="text-[11px] font-semibold text-text-muted">
        {label}
      </span>
    </div>
  )
}

/** A confirmed card on its way out: flies off from where it was let go and is
 *  removed when it lands. Never cancelled, so it never snaps back. */
function LeavingCard({ item, onDone }: { item: Leaving; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const done = useRef(onDone)
  done.current = onDone
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const reduced = prefersReducedMotion()
    const dx = item.dir * (window.innerWidth * 0.9 + 200)
    const anim = reduced
      ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-out', fill: 'forwards' })
      : el.animate(
          [
            { transform: item.from, opacity: 1 },
            { transform: `translate(${dx}px, -10px) rotate(${item.dir * 24}deg)`, opacity: 0 },
          ],
          { duration: LEAVE_MS, easing: EASE.swift, fill: 'forwards' },
        )
    let alive = true
    const finish = () => {
      if (alive) done.current()
    }
    anim.finished.then(finish, finish)
    return () => {
      alive = false
    }
  }, [item])
  return (
    <div
      ref={ref}
      aria-hidden
      data-swipe-card="leaving"
      className={`pointer-events-none absolute inset-0 mx-auto flex ${CARD_MAX_W} flex-col justify-end`}
      style={{ transform: item.from, zIndex: STACK_DEPTH + 1, containerType: 'size' }}
    >
      <SwipeCardFace entry={item.entry} owned={item.owned} />
    </div>
  )
}

// ── the card face — shared by the interactive front card and the static peek ──
function SwipeCardFace({
  entry,
  owned: running,
  onOpenDetail,
}: {
  entry: FeedEntry
  /** feed.ts runningOwned's entry for this row: earlier copies in this scan counted. */
  owned?: RunningOwned
  /** Only the front card opens the detail; the cards behind and a leaving one don't. */
  onOpenDetail?: (cardId: string) => void
}) {
  const selectedVariant = entry.variants.find((v) => v.variantId === entry.variantId)
  const owned = running?.before ?? selectedVariant?.ownedQuantity ?? 0
  const resultingTotal = running?.after ?? owned + entry.quantity
  const variantsLoading = entry.matched && entry.variants.length === 0
  const corners = numberCorners(entry)
  const caption = readCaption(entry.read)
  // A still-open question has no named card to show; the read the race saw is
  // the evidence it can offer instead (the list's hint chip, same words).
  const hint = !entry.matched ? ocrHintLabel(entry.identity?.read ?? null) : null

  return (
    <div className="flex w-full flex-col overflow-hidden rounded-2xl border border-border-default bg-surface-secondary shadow-elevated">
      {/* As tall as the two images need at this width, and no taller than the
          stack leaves room for under the info rows (FACE_INFO_PX): the card is
          never taller than its images, so no band of empty card sits between
          the pictures and their name. */}
      <div data-swipe-compare className="flex gap-[6px] px-[6px] pt-[6px]" style={{ height: COMPARE_HEIGHT }}>
        <ComparePane
          kind="capture"
          label="Your scan"
          srcs={[entry.capturePreviewUrl]}
          region={CAPTURE_NUMBER_REGION[corners.capture]}
          corner={corners.capture}
          caption={caption ? `Read ${caption}` : null}
        />
        {entry.matched && entry.images ? (
          <ComparePane
            kind="match"
            label="Match"
            srcs={[directArtUrl(entry.images.high), entry.images.high, entry.images.low]}
            region={CATALOG_NUMBER_REGION[corners.catalog]}
            corner={corners.catalog}
            caption={`Card ${entry.number}`}
            onOpen={onOpenDetail && entry.cardId ? () => onOpenDetail(entry.cardId!) : undefined}
          />
        ) : (
          <EmptyMatchPane text={entry.open ? `Which ${entry.open.label}?` : 'No match yet'} />
        )}
      </div>
      <div className="flex shrink-0 flex-col justify-center gap-[2px] px-[12px]" style={{ height: FACE_INFO_PX }}>
        <div className="flex items-center gap-[8px]">
          <span className="min-w-0 flex-1 truncate font-display text-[17px] font-semibold leading-[22px] text-text-primary">
            {entry.matched ? entry.name : entry.open ? `${entry.open.label} · which printing?` : 'Needs your input'}
          </span>
          {running && running.copies > 1 && (
            <span className="shrink-0 text-[11px] font-bold text-text-secondary">
              copy {running.copy} of {running.copies}
            </span>
          )}
        </div>
        <div className="flex items-center gap-[8px] text-[12px] leading-[18px] text-text-muted">
          {entry.matched ? (
            <>
              <span className="inline-flex min-w-0 flex-1 items-center gap-[5px]">
                <span className="truncate">
                  {entry.setName} · {fmtNumber(entry.number)}
                </span>
                {entry.rarity && <RarityMark rarity={entry.rarity} decorative />}
              </span>
              <span data-swipe-owned className="shrink-0 whitespace-nowrap">
                You'll have{' '}
                {variantsLoading ? (
                  '…'
                ) : (
                  <span className="font-bold tabular-nums text-text-primary">
                    {owned} <span className="font-normal text-text-muted">+ {entry.quantity} →</span>{' '}
                    <span className="text-action-primary-strong">{resultingTotal}</span>
                  </span>
                )}
              </span>
            </>
          ) : (
            <span className="truncate">{hint ? `No confident match · ${hint}` : 'No confident match · tap Pick card'}</span>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * One side of the comparison: a card-shaped image, as large as its half of the
 * card allows (sized by container units, so it fits whichever of width and
 * height runs out first), its label, and the magnified number callout in the
 * corner the number is printed in.
 */
function ComparePane({
  kind,
  label,
  srcs,
  region,
  corner,
  caption,
  onOpen,
}: {
  kind: 'capture' | 'match'
  label: string
  srcs: (string | null)[]
  region: Region
  corner: NumberCorner
  caption: string | null
  onOpen?: () => void
}) {
  const [step, setStep] = useState(0)
  const list = srcs.filter((s): s is string => !!s)
  const src = list[step] ?? null
  const fit: CSSProperties = {
    width: `min(100cqw, calc(100cqh * ${CARD_ASPECT_RATIO}))`,
    aspectRatio: CARD_ASPECT_RATIO_CSS,
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <span className="h-[16px] shrink-0 text-center text-[10px] font-bold uppercase leading-[16px] tracking-wide text-text-muted">{label}</span>
      <div className="relative min-h-0 flex-1" style={{ containerType: 'size' }}>
        <div
          data-compare={kind}
          className={`absolute left-1/2 top-0 -translate-x-1/2 overflow-hidden rounded-[10px] bg-surface-tertiary ${onOpen ? 'cursor-pointer' : ''}`}
          style={fit}
          onClick={onOpen}
        >
          {src && (
            <img
              src={src}
              alt={kind === 'capture' ? 'Your scan' : label}
              draggable={false}
              onError={() => setStep((s) => s + 1)}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
          {src && <NumberCallout src={src} region={region} corner={corner} caption={caption} kind={kind} onError={() => setStep((s) => s + 1)} />}
        </div>
      </div>
    </div>
  )
}

/** The magnifier: `region` of the image, drawn across most of the pane's width. */
function NumberCallout({
  src,
  region,
  corner,
  caption,
  kind,
  onError,
  inline = false,
}: {
  src: string
  region: Region
  corner: NumberCorner
  caption: string | null
  kind: 'capture' | 'match'
  onError: () => void
  /** In the flow (the picker's evidence row) rather than over its image's corner. */
  inline?: boolean
}) {
  const m = magnify(region, CARD_ASPECT_RATIO)
  return (
    <div
      data-callout={inline ? undefined : kind}
      className={`${inline ? 'relative w-full' : `absolute bottom-[4px] ${corner === 'left' ? 'left-[4px]' : 'right-[4px]'} w-[calc(100%-8px)]`} overflow-hidden rounded-[7px] border-2 border-action-primary bg-black shadow-elevated`}
    >
      <div className="relative w-full overflow-hidden" style={{ aspectRatio: String(m.boxAspect) }}>
        <img
          src={src}
          alt=""
          draggable={false}
          onError={onError}
          className="absolute"
          style={{ width: `${m.width}%`, height: `${m.height}%`, left: `${m.left}%`, top: `${m.top}%`, maxWidth: 'none' }}
        />
      </div>
      {caption && (
        <div className="truncate bg-surface-primary px-[5px] py-[1px] text-center text-[11px] font-bold tabular-nums leading-[15px] text-text-primary">
          {caption}
        </div>
      )}
    </div>
  )
}

function EmptyMatchPane({ text }: { text: string }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <span className="h-[16px] shrink-0 text-center text-[10px] font-bold uppercase leading-[16px] tracking-wide text-text-muted">Match</span>
      <div className="relative min-h-0 flex-1" style={{ containerType: 'size' }}>
        <div
          data-compare="match-empty"
          className="absolute left-1/2 top-0 flex -translate-x-1/2 flex-col items-center justify-center gap-[6px] rounded-[10px] border-2 border-dashed border-warning/70 p-[10px] text-center"
          style={{ width: `min(100cqw, calc(100cqh * ${CARD_ASPECT_RATIO}))`, aspectRatio: CARD_ASPECT_RATIO_CSS }}
        >
          <Icon name="alert" size={20} className="text-warning" />
          <span className="text-[12px] font-semibold text-text-secondary">{text}</span>
        </div>
      </div>
    </div>
  )
}

function PrintingAndQuantity({
  entry,
  onQuantityChange,
  onVariantChange,
  onRetryPrintings,
}: {
  entry: FeedEntry
  onQuantityChange: (id: string, quantity: number) => void
  onVariantChange: (id: string, variantId: number) => void
  onRetryPrintings?: (cardId: string) => void
}) {
  const pick = entry.matched && needsPrinting(entry)
  return (
    <div className="flex flex-wrap items-center justify-center gap-[10px]">
      {entry.matched && entry.variants.length > 1 && (
        // Unpicked, nothing shows as chosen: a select fires no change event
        // for the option already showing, so a preselected primary could not
        // be picked (FeedEntryCard's printing slot, 2026-12-05).
        <select
          data-swipe-printing={pick ? 'needs-pick' : 'picked'}
          value={entry.printingPicked ? (entry.variantId ?? '') : ''}
          aria-label={`Printing of ${entry.name}`}
          onChange={(ev) => onVariantChange(entry.id, Number(ev.target.value))}
          className={`h-[34px] max-w-[190px] rounded-full border bg-surface-secondary px-[10px] text-[14px] ${
            pick ? 'border-warning font-semibold text-text-primary' : 'border-border-default text-text-body'
          }`}
        >
          {!entry.printingPicked && (
            <option value="" disabled>
              Which printing?
            </option>
          )}
          {entry.variants.map((v) => (
            <option key={v.variantId} value={v.variantId}>
              {v.displayName}
            </option>
          ))}
        </select>
      )}
      {entry.matched && entry.variants.length === 1 && (
        <span data-swipe-printing="single" className="text-[13px] font-semibold text-text-secondary">
          {entry.variants[0]!.displayName}
        </span>
      )}
      {entry.matched && entry.variants.length === 0 && entry.cardId && (
        <span data-swipe-printing={entry.printingsLoad ?? 'loading'} className="flex items-center gap-[6px] text-[12px] text-text-muted">
          {entry.printingsLoad === 'failed' ? (
            <>
              Printings didn’t load
              {onRetryPrintings && (
                <button
                  type="button"
                  onClick={() => onRetryPrintings(entry.cardId!)}
                  className="h-[28px] rounded-full border border-border-default px-[10px] text-[12px] font-bold text-text-primary hover:bg-surface-tertiary"
                >
                  Retry
                </button>
              )}
            </>
          ) : entry.printingsLoad === 'empty' ? (
            'No printings listed'
          ) : (
            'Loading printings…'
          )}
        </span>
      )}
      <div className="inline-flex h-[34px] items-center overflow-hidden rounded-full border border-border-default bg-surface-secondary">
        <button
          type="button"
          aria-label="One fewer"
          onClick={() => onQuantityChange(entry.id, entry.quantity - 1)}
          className="grid h-[32px] w-[34px] place-items-center text-[16px] text-text-secondary hover:bg-surface-tertiary hover:text-text-primary"
        >
          −
        </button>
        <span data-swipe-quantity className="min-w-[28px] text-center text-[14px] font-bold tabular-nums text-text-primary">
          {entry.quantity}
        </span>
        <button
          type="button"
          aria-label="One more"
          onClick={() => onQuantityChange(entry.id, entry.quantity + 1)}
          className="grid h-[32px] w-[34px] place-items-center text-[16px] text-text-secondary hover:bg-surface-tertiary hover:text-text-primary"
        >
          +
        </button>
      </div>
    </div>
  )
}

/**
 * THE LIST'S PICKER, in place of the front card: the same `AlternatesPopover`
 * a list row opens — the read's candidates, the hash's, and the catalogue
 * search box — with swipe review's ways out underneath.
 */
function SwipePicker({
  entry,
  onPick,
  onClose,
  onSkip,
  onDiscard,
  onOpenReject,
}: {
  entry: FeedEntry
  onPick: (m: ScanMatch) => void
  onClose: () => void
  onSkip: () => void
  onDiscard: () => void
  onOpenReject?: () => void
}) {
  const openFamily = !entry.matched && entry.open ? entry.open : null
  const needsInput = !entry.matched && !openFamily
  const ocrHint = ocrHintLabel(entry.identity?.read ?? null)
  const caption = readCaption(entry.read)
  const chip = ocrHint ?? (caption ? `read ${caption}` : null)
  const corner = numberCorners(entry).capture
  const way = 'flex flex-1 items-center justify-center gap-[6px] rounded-lg p-[7px] text-[12px] font-semibold text-text-muted hover:bg-surface-tertiary hover:text-text-primary'
  return (
    <AlternatesPopover
      matches={entry.alternates}
      currentCardId={entry.cardId}
      onPick={onPick}
      onClose={onClose}
      className="absolute inset-x-0 top-0 z-30 w-full"
      title={needsInput ? 'Which card is this?' : openFamily ? `Which ${openFamily.label}?` : 'Change to · tap a card'}
      searchable
      // THE CARD STAYS IN VIEW WHILE PICKING: the capture and its magnified
      // number, beside the read, so a candidate can be checked against both.
      hint={
        <div data-picker-evidence className="mx-[6px] mb-[4px] flex items-center gap-[8px]">
          <img
            src={entry.capturePreviewUrl}
            alt="Your scan"
            draggable={false}
            className="w-[40px] shrink-0 rounded-[5px] object-cover"
            style={{ aspectRatio: CARD_ASPECT_RATIO_CSS }}
          />
          <div className="w-[132px] shrink-0">
            <NumberCallout inline src={entry.capturePreviewUrl} region={CAPTURE_NUMBER_REGION[corner]} corner={corner} caption={null} kind="capture" onError={() => {}} />
          </div>
          {chip && (
            <span className="min-w-0 truncate rounded-full bg-surface-tertiary px-[8px] py-[3px] text-[11px] font-semibold text-text-secondary">{chip}</span>
          )}
        </div>
      }
      footer={
        <div className="mt-[4px] border-t border-divider-subtle pt-[6px]">
          {entry.alternates.length === 0 && (
            <p className="px-[6px] pb-[6px] text-[11px] text-text-muted">The matcher had no guesses for this one. Search above.</p>
          )}
          <div className="flex flex-wrap">
            <button type="button" data-picker-back onClick={onClose} className={way}>
              <Icon name="chevron-left" size={12} /> Back
            </button>
            {openFamily && onOpenReject && (
              <button type="button" data-open-not-this onClick={onOpenReject} className={way}>
                Not this card?
              </button>
            )}
            {!entry.matched && (
              <button type="button" data-picker-skip onClick={onSkip} className={way}>
                Leave it flagged
              </button>
            )}
            {!entry.matched && (
              <button type="button" onClick={onDiscard} className={way}>
                <Icon name="close" size={12} /> Discard
              </button>
            )}
          </div>
        </div>
      }
    />
  )
}
