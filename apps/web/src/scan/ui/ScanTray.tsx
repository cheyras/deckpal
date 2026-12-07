// THE TRAY (owner request 2026-12-06) — the scan step's whole record of what has
// been captured: ONE sideways-scrolling row of small thumbnails under the
// camera, newest at the LEFT. It replaces two things at once: the stack that
// parked captures on the camera's right edge while they were identified, and
// the list under the camera ("way too verbose", "redundant with the verify
// step"). "I want the definite visual focus to be just the action of scanning."
//
// A capture flies from the shutter straight into its slot here (handoff.ts
// deliverToTray) and stays in that slot until it is added or removed. It shows
// the reader's own photo first; when identification names it, the same
// thumbnail shows the card's catalog art instead. A circular badge in its
// corner says where it is (tray.ts TrayState): waiting its turn, being
// identified, done, needing the reader, or needing a printing. A second badge,
// bottom left, marks "same card again".
//
// Tapping a thumbnail that is a row opens the bottom sheet (Scan.tsx) with that
// row's editing. A capture still being worked on has nothing to edit yet and
// is not a button.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { CardImage } from '../../components/CardImage'
import { Icon } from '../../components/Icon'
import { Spinner } from '../../components/ui'
import { SCAN_TRAY_PX, SCAN_TRAY_THUMB_PX } from './coords'
import { DURATION, EASE, prefersReducedMotion } from './motion'
import { TRAY_STATE_LABEL, type TrayItem, type TrayState } from './tray'

const THUMB_H = Math.round((SCAN_TRAY_THUMB_PX * 88) / 63)

export function ScanTray({
  items,
  onNodeRef,
  onOpen,
  currentEpisodeId = null,
  scrollToId = null,
  scrollSignal = 0,
  layout = 'row',
}: {
  items: readonly TrayItem[]
  /** Every thumbnail's node, for the capture courier to home on (handoff.ts). */
  onNodeRef: (id: string, el: HTMLElement | null) => void
  /** A row's thumbnail was tapped. */
  onOpen: (id: string) => void
  /** The capture the pill's "Scanned ✓" is about: ringed, so the two read as one. */
  currentEpisodeId?: string | null
  /** Bring this thumbnail into view (voice's "that one"), once per signal. */
  scrollToId?: string | null
  scrollSignal?: number
  /**
   * `row` (default): one sideways-scrolling row, SCAN_TRAY_PX tall, under the
   * camera. `grid` (a phone on its side, review of #447): the thumbnails wrap
   * to fill the panel beside the camera, newest first in reading order, and it
   * scrolls vertically. The same thumbnails, badges and tap targets.
   */
  layout?: 'row' | 'grid'
}) {
  const grid = layout === 'grid'
  const scrollerRef = useRef<HTMLDivElement>(null)
  const nodesRef = useRef(new Map<string, HTMLElement>())
  const prevPosRef = useRef(new Map<string, { x: number; y: number }>())
  const firstIdRef = useRef<string | null>(null)

  // A NEW CAPTURE ARRIVES FIRST (the left of the row; the grid's top left). If
  // the reader is at (or near) the start, the others move to make room (a FLIP
  // on their layout position, transform only) and the tray stays at the start,
  // so the newest is the one in view. Scrolled away to look at older ones
  // (review of #447), the thumbnail being looked at must not slide off under
  // them: the scroll position follows its layout shift, and nothing animates.
  useLayoutEffect(() => {
    const sc = scrollerRef.current
    const prev = prevPosRef.current
    const along = (p: { x: number; y: number }) => (grid ? p.y : p.x)
    const scrolled = sc ? (grid ? sc.scrollTop : sc.scrollLeft) : 0
    const span = grid ? THUMB_H : SCAN_TRAY_THUMB_PX
    const atStart = !sc || scrolled < span
    const next = new Map<string, { x: number; y: number }>()
    for (const [id, el] of nodesRef.current) next.set(id, { x: el.offsetLeft, y: el.offsetTop })
    prevPosRef.current = next
    const firstId = items[0]?.id ?? null
    const newFirst = firstId !== firstIdRef.current
    firstIdRef.current = firstId
    if (sc && !atStart) {
      // The anchor: the first thumbnail that was in view and is still here.
      let delta = 0
      for (const [id, first] of [...prev].sort((x, y) => along(x[1]) - along(y[1]) || x[1].x - y[1].x)) {
        const last = next.get(id)
        if (last === undefined || along(first) + span <= scrolled) continue
        delta = along(last) - along(first)
        break
      }
      if (Math.abs(delta) >= 0.5) {
        if (grid) sc.scrollTop += delta
        else sc.scrollLeft += delta
      }
      return
    }
    if (!prefersReducedMotion()) {
      for (const [id, last] of next) {
        const first = prev.get(id)
        if (first === undefined) continue
        const dx = first.x - last.x
        const dy = first.y - last.y
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
        nodesRef.current
          .get(id)
          ?.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: DURATION.stackReflow, easing: EASE.swift })
      }
    }
    if (sc && firstId && newFirst) {
      if (grid) sc.scrollTop = 0
      else sc.scrollLeft = 0
    }
  }, [items, grid])

  useEffect(() => {
    if (!scrollToId) return
    nodesRef.current.get(scrollToId)?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' })
  }, [scrollToId, scrollSignal])

  return (
    <div
      ref={scrollerRef}
      data-scan-tray
      role="list"
      aria-label="Scanned cards"
      data-scan-tray-layout={layout}
      // The grid's columns: as many 64 px thumbnails as the panel holds.
      style={grid ? { gridTemplateColumns: `repeat(auto-fill, ${SCAN_TRAY_THUMB_PX}px)` } : { height: SCAN_TRAY_PX }}
      className={
        grid
          ? 'relative grid min-h-0 flex-1 content-start justify-start gap-x-[14px] gap-y-[16px] overflow-y-auto overflow-x-hidden overscroll-y-contain bg-surface-primary px-[16px] py-[14px]'
          : 'relative flex shrink-0 items-center gap-[12px] overflow-x-auto overflow-y-hidden overscroll-x-contain bg-surface-primary px-[14px]'
      }
    >
      {items.length === 0 ? (
        <div data-scan-tray-empty className="col-span-full flex items-center gap-[12px] text-[13px] text-text-muted">
          <div
            aria-hidden="true"
            className="shrink-0 rounded-md border-2 border-dashed border-border-default"
            style={{ width: SCAN_TRAY_THUMB_PX, height: THUMB_H }}
          />
          <span>Scanned cards line up here</span>
        </div>
      ) : (
        items.map((item) => {
          const label = `${item.name ?? 'Scanned card'}: ${TRAY_STATE_LABEL[item.state]}${item.repeat ? ', same card as the scan before' : ''}`
          const current = item.id === currentEpisodeId
          const body = (
            <>
              <div
                className={`relative h-full w-full overflow-hidden rounded-md shadow-panel ${current ? 'ring-2 ring-action-primary' : 'ring-1 ring-black/10'}`}
              >
                {/* The reader's own capture, always underneath: the catalog art,
                    once the card is named, loads over it in the same place. */}
                <img
                  src={item.previewUrl}
                  alt=""
                  draggable={false}
                  className={`absolute inset-0 h-full w-full object-cover ${item.state === 'queued' ? 'opacity-75 grayscale-[35%]' : ''}`}
                />
                {item.art && (
                  <div className="absolute inset-0" data-tray-art>
                    {/* The smallest tier there is: `low` at a 64 px `sizes`. */}
                    <CardImage low={item.art.low} high={item.art.high} alt="" radius={6} sizes={`${SCAN_TRAY_THUMB_PX}px`} className="bg-transparent!" />
                  </div>
                )}
              </div>
              <StateBadge state={item.state} />
              {item.repeat && (
                <span
                  data-tray-repeat
                  title="Same card as the scan before"
                  className="absolute bottom-[4px] left-[4px] flex h-[22px] w-[22px] items-center justify-center rounded-full bg-surface-secondary text-action-primary-strong shadow-panel ring-2 ring-surface-primary"
                >
                  <Icon name="copy" size={12} strokeWidth={2.25} />
                </span>
              )}
            </>
          )
          const common = {
            ref: (el: HTMLElement | null) => {
              if (el) nodesRef.current.set(item.id, el)
              else nodesRef.current.delete(item.id)
              onNodeRef(item.id, el)
            },
            'data-tray-id': item.id,
            'data-tray-state': item.state,
            'data-tray-kind': item.kind,
            'data-current-episode': current || undefined,
            role: 'listitem',
            style: { width: SCAN_TRAY_THUMB_PX, height: THUMB_H, visibility: item.arriving ? ('hidden' as const) : undefined },
            className: 'relative shrink-0',
          }
          return item.kind === 'row' ? (
            <div key={item.id} {...common}>
              <button
                type="button"
                aria-label={`${label}. Open to edit`}
                onClick={() => onOpen(item.id)}
                className="block h-full w-full rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-primary"
              >
                {body}
              </button>
            </div>
          ) : (
            <div key={item.id} {...common} aria-label={label}>
              {body}
            </div>
          )
        })
      )}
    </div>
  )
}

/**
 * The corner badge. Five states, each its own colour AND its own glyph, so no
 * two are told apart by colour alone. Queued is grey and still — waiting is not
 * a fault; processing turns; done is green; the two that need the reader are
 * amber (which card?) and the brand colour (which printing?).
 */
function StateBadge({ state }: { state: TrayState }) {
  const base =
    'pointer-events-none absolute -right-[7px] -top-[7px] flex h-[24px] w-[24px] items-center justify-center rounded-full shadow-panel ring-2 ring-surface-primary'
  if (state === 'queued')
    return (
      <span data-tray-badge="queued" className={`${base} bg-surface-tertiary text-text-muted`}>
        <Icon name="clock" size={15} strokeWidth={2.25} />
      </span>
    )
  if (state === 'processing')
    return (
      <span data-tray-badge="processing" className={`${base} bg-surface-secondary text-action-primary`}>
        <Spinner inline size={14} />
      </span>
    )
  if (state === 'done')
    return (
      <span data-tray-badge="done" className={`${base} bg-change-positive text-surface-primary`}>
        <Icon name="check" size={14} strokeWidth={3} />
      </span>
    )
  if (state === 'needs-you')
    return (
      <span data-tray-badge="needs-you" className={`${base} bg-warning text-surface-primary`}>
        <Icon name="question" size={16} strokeWidth={2.75} />
      </span>
    )
  return (
    <span data-tray-badge="needs-printing" className={`${base} bg-brand-secondary-400 text-surface-primary`}>
      <Icon name="sparkle" size={14} />
    </span>
  )
}
