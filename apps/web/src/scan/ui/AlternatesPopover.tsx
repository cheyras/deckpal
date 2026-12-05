// "Wrong card?" (or, on a needs-attention row, "pick a match") — the top-k
// alternates popover from prototype.html's `openAlternates`: an overlay, not
// a page, positioned under the entry that opened it.
//
// TWO CALLERS SINCE 2026-09-05. `FeedEntryCard` opens it under a list row, and
// `IncomingStack` opens it beside a needs-you thumbnail that never reached the
// list — the ruling's "tappable to pick/retake". Same list, same tap, same
// meaning, so it is the same component with three optional slots (`className`
// for where it hangs, `hint` for what OCR read, `footer` for retake) rather
// than a second popover that would drift from this one.
//
// ── AND TWO KINDS OF CANDIDATE SINCE 2026-09-07 ────────────────────────────
//
// The owner's report, with a screenshot: a toploadered Ultra Ball landed
// needs-input, the chip above this list read `read "Ultra Ball"`, and the five
// rows under it were the phash ranking — Binding Mochi at 81 %, and not one
// Ultra Ball. "As silly as it gets."
//
// The list now carries the resolve ladder's candidates too, above the hash's,
// and the reason they were kept out before still holds: they have no Hamming
// distance, and a list ranked by distance must not contain entries that have
// none. So they are not ranked with them — they are a GROUP ABOVE, and the seam
// between the two is drawn (`SEAM_LABEL`) so the reader can see which question
// each half answers. A candidate with no distance shows no percentage at all
// rather than a 0 % it did not earn.
//
// ── AND A SEARCH BOX SINCE 2026-12-05 (owner ruling, O4) ────────────────────
//
// Three energies on 12-05 landed with the right card in neither group (F17-F19),
// and the way out was "Discard and retake". With `searchable` the picker has a
// real input under its title: two characters or more ask the catalogue
// (pickerSearch.ts) and its results REPLACE both groups until the box is
// cleared. A result is picked through the same `onPick` as a suggestion, so the
// row goes through `feed.resolveRow` and then asks for its printing like any
// other. The OCR read stays a chip, beside the box: evidence, not a query.
//
// THE KEYBOARD. On a phone the on-screen keyboard covers the bottom ~45 % of
// the screen, and this popover hangs under whatever row opened it. So the
// popover is capped in height with its own scroll (the box stays pinned at its
// top), and focusing the box scrolls the row to the top of the list, which puts
// the box in the upper half of the screen, clear of the keyboard.
import { useRef, useState, type ReactNode } from 'react'
import { CardImage } from '../../components/CardImage'
import { useDismiss } from '../../components/ui/useDismiss'
import { fmtNumber } from '../../lib/format'
import type { ScanCandidate, ScanMatch } from '../../lib/api'
import { toPickedMatch } from './identity'
import { SEARCH_MIN_CHARS } from './pickerSearch'
import { usePickerSearch } from './usePickerSearch'
import { Icon } from '../../components/Icon'

/** Where it hangs by default: under the row that opened it, which is what the
 *  prototype did and what every list row still wants. */
const ANCHOR_UNDER_ROW = 'absolute left-0 top-[calc(100%+6px)] z-30 w-[240px]'

/** The seam between the two groups. Drawn only when there are two — a list that
 *  is all one kind is the list this popover always was and needs no caption. */
const SEAM_LABEL = 'Others that look similar'

/** The nearest ancestor that scrolls vertically: the list the row lives in. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

/** The bottom of the list's own sticky header (the count and sort), if any: rows under it are hidden. */
function stickyBottom(scroller: HTMLElement): number {
  let bottom = scroller.getBoundingClientRect().top
  for (const c of Array.from(scroller.children)) {
    if (getComputedStyle(c).position !== 'sticky') continue
    const r = c.getBoundingClientRect()
    if (r.height > 0) bottom = Math.max(bottom, r.bottom)
  }
  return bottom
}

/**
 * Bring the search box clear of the keyboard: the row that opened the picker
 * goes to the top of its list, just under the list's sticky header, and if the
 * box would still sit below what is visible — the list's bottom edge (the Add
 * bar under it) or the visual viewport's (the keyboard, where it shrinks the
 * page) — the list scrolls on until it does not. Once on focus, and once more
 * when the visual viewport resizes under it (the keyboard arriving), because
 * iOS may scroll on its own in between.
 */
function liftForKeyboard(popover: HTMLElement | null): void {
  const row = popover?.parentElement
  const input = popover?.querySelector('input')
  if (!row || !input) return
  const lift = () => {
    const scroller = scrollerOf(row)
    if (!scroller) return
    let delta = row.getBoundingClientRect().top - stickyBottom(scroller)
    const vv = window.visualViewport
    const visibleBottom = Math.min(scroller.getBoundingClientRect().bottom, vv ? vv.offsetTop + vv.height : Infinity)
    const over = input.getBoundingClientRect().bottom - delta + 8 - visibleBottom
    if (over > 0) delta += over
    if (Math.abs(delta) > 1) scroller.scrollTop += delta
  }
  lift()
  const vv = window.visualViewport
  if (!vv) return
  const once = () => {
    lift()
    vv.removeEventListener('resize', once)
  }
  vv.addEventListener('resize', once)
  window.setTimeout(() => vv.removeEventListener('resize', once), 1_000)
}

export function AlternatesPopover({
  matches,
  currentCardId,
  onPick,
  onClose,
  className = ANCHOR_UNDER_ROW,
  title = 'Top matches · tap to correct',
  hint,
  footer,
  searchable = false,
}: {
  matches: ScanCandidate[]
  /** The row's current identity, if it has one — rendered non-clickable at
   *  the top. A "needs attention" row (no confident match) has none, so
   *  every guess below is a live choice. */
  currentCardId: string | null
  /**
   * The reader's choice, in the FEED ROW's shape.
   *
   * Converted here rather than at every call site: `toPickedMatch` translates
   * "no phash opinion" from the wire's `null` into the row's long-standing
   * `-1`/`0`, which is what `feed.resolveRow` writes and what `FeedEntryCard`
   * reads to draw provenance instead of a meter.
   */
  onPick: (m: ScanMatch) => void
  onClose: () => void
  /** Positioning + width. Defaults to hanging under the row that opened it. */
  className?: string
  title?: string
  /**
   * Evidence to show above the candidates — the OCR read, as a chip.
   *
   * Above and not among them: the read is not a candidate, it is the thing the
   * reader can check against the card in their hand in a second. The cards it
   * found are the first group below.
   */
  hint?: ReactNode
  /** An action below the candidates — retake, on a stack thumbnail. */
  footer?: ReactNode
  /** Draw the catalogue search box (pickerSearch.ts) under the title. */
  searchable?: boolean
}) {
  const ref = useDismiss<HTMLDivElement>(true, onClose)
  const [query, setQuery] = useState('')
  // The picker's height when the box took focus, kept as its floor: the lift
  // scrolled the list to make room for it, and a shorter picker ("Searching…")
  // would let the list clamp back down under the keyboard.
  const [floor, setFloor] = useState<number | null>(null)
  // The sets the read pointed at: their cards lead the search results.
  const readSetIds = useRef<Set<string>>(new Set()).current
  readSetIds.clear()
  for (const m of matches) if (m.from === 'read') readSetIds.add(m.setId)
  const search = usePickerSearch(searchable ? query : '', readSetIds)
  const searching = searchable && query.trim().length >= SEARCH_MIN_CHARS
  // A failed search leaves the suggestions where they were.
  const showCandidates = !searching || search.status === 'error'
  // The seam sits before the first candidate the read did not contribute, and
  // only when the read contributed any. `mergeCandidates` guarantees the groups
  // are contiguous and in this order, so one index is the whole of it.
  const readCount = matches.filter((m) => m.from === 'read').length
  const seamAt = readCount > 0 && readCount < matches.length ? readCount : -1

  return (
    <div
      ref={ref}
      role="menu"
      data-picker
      className={`${className} rounded-xl border border-border-default bg-surface-secondary p-[8px] shadow-elevated motion-safe:animate-[sheet-panel-in_180ms_cubic-bezier(0.22,0.61,0.36,1)_both] ${
        searchable ? 'max-h-[min(60svh,420px)] overflow-y-auto overscroll-contain' : ''
      }`}
      style={floor != null ? { minHeight: floor } : undefined}
    >
      <h4 className="px-[6px] pb-[6px] pt-[4px] text-[11px] font-bold uppercase tracking-wide text-text-muted">{title}</h4>
      {searchable ? (
        <div className="sticky -top-[8px] z-10 -mx-[8px] mb-[4px] bg-surface-secondary px-[8px] pb-[6px] pt-[2px]">
          <label className="relative flex items-center">
            <Icon name="search" size={13} className="pointer-events-none absolute left-[9px] text-text-muted" />
            <input
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label="Search all cards"
              placeholder="Search cards"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => {
                if (ref.current) setFloor(ref.current.offsetHeight)
                liftForKeyboard(ref.current)
              }}
              // 16 px: iOS zooms the page into any input set smaller.
              className="h-[34px] w-full rounded-lg border border-border-default bg-surface-primary pl-[28px] pr-[8px] text-[16px] text-text-primary placeholder:text-text-muted focus:border-action-primary focus:outline-none"
            />
          </label>
          {hint && <div className="mt-[6px]">{hint}</div>}
        </div>
      ) : (
        hint
      )}
      {searching && (
        <div data-search-results>
          {search.status === 'loading' && <p className="px-[6px] py-[8px] text-[11px] text-text-muted">Searching…</p>}
          {search.status === 'error' && <p className="px-[6px] py-[8px] text-[11px] text-text-muted">Search is unavailable</p>}
          {search.status === 'done' && search.results.length === 0 && (
            <p className="px-[6px] py-[8px] text-[11px] text-text-muted">No cards match “{search.query}”</p>
          )}
          {search.status === 'done' &&
            search.results.map((m) => (
              <button
                key={m.cardId}
                type="button"
                role="menuitem"
                disabled={m.cardId === currentCardId}
                onClick={() => {
                  onPick(toPickedMatch(m))
                  onClose()
                }}
                className={`flex w-full items-center gap-[8px] rounded-lg p-[7px] text-left ${
                  m.cardId === currentCardId ? 'bg-halo-neutral' : 'hover:bg-surface-tertiary'
                }`}
              >
                <div className="w-[26px] shrink-0">
                  <CardImage low={m.images.low} high={m.images.high} alt="" radius={4} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-bold leading-[16px] text-text-primary">{m.name}</div>
                  <div className="truncate text-[10px] text-text-muted">
                    {m.setName} · {fmtNumber(m.number)}
                  </div>
                </div>
              </button>
            ))}
        </div>
      )}
      {showCandidates && matches.map((m, i) => {
        const isCurrent = m.cardId === currentCardId
        return (
          <div key={m.cardId}>
            {i === seamAt && (
              <h5 className="mt-[6px] border-t border-divider-subtle px-[6px] pb-[4px] pt-[6px] text-[10px] font-bold uppercase tracking-wide text-text-muted">
                {SEAM_LABEL}
              </h5>
            )}
            <button
              type="button"
              role="menuitem"
              disabled={isCurrent}
              onClick={() => {
                onPick(toPickedMatch(m))
                onClose()
              }}
              className={`flex w-full items-center gap-[8px] rounded-lg p-[7px] text-left ${
                isCurrent ? 'bg-halo-neutral' : 'hover:bg-surface-tertiary'
              }`}
            >
              <div className="w-[26px] shrink-0">
                <CardImage low={m.images.low} high={m.images.high} alt="" radius={4} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-bold leading-[16px] text-text-primary">{m.name}</div>
                <div className="truncate text-[10px] text-text-muted">
                  {m.setName} · {fmtNumber(m.number)}
                </div>
              </div>
              {/* A percentage is a MEASUREMENT — the bit-similarity of a hash
                  that actually saw this card. A candidate the ladder found by
                  name has no such number, and printing 0 % beside it would read
                  as "certainly not this one" about the likeliest card here. */}
              {m.confidence != null && (
                <span className="shrink-0 text-[11px] font-extrabold tabular-nums text-text-secondary">
                  {Math.round(m.confidence * 100)}%
                </span>
              )}
            </button>
          </div>
        )
      })}
      {footer}
    </div>
  )
}
