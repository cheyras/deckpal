// One verify-feed row — card image, name, setName · number, variant chip,
// confidence meter, quantity stepper, "wrong card? / pick a match" popover,
// and a small report affordance. Ported from prototype.html's
// `buildFeedEntry` + `openAlternates`.
//
// ── THE NEEDS-INPUT ROW (owner ruling, 2026-09-06) ──────────────────────────
//
// "If the resolution is 'needs your input' they should still go down to the
// list." So a capture nothing could name arrives HERE, not on the camera, and
// this row is where the question gets asked:
//
//   * amber, and marked as a question rather than a card — the reader scanning
//     the list has to be able to see which rows are still owed an answer without
//     reading any of them;
//   * showing the CAPTURE, because the picture is the whole of what the reader
//     has to work with;
//   * carrying the same picker the stack used to open — the tie-gated
//     candidates, the OCR read as a hint chip, and the way out — opened by
//     tapping the capture itself or the "pick a match" link, in place, without
//     leaving the list;
//   * and never a quantity stepper, because a row that is not a card yet cannot
//     be two of it (`feed.ts`: an unresolved row merges with nothing).
//
// Resolving one turns it into an ordinary row through `feed.resolveRow`, in
// place, and the printing slot picks up from there.
//
// ── ONE ROW IS ONE SCAN (owner ruling, 2026-09-07) ──────────────────────────
//
// "Separate every scan into different inline items in the list." Nothing here
// changes shape for that — the row already drew one capture and one printing
// selector — but two things about it stop being incidental and become the
// point: the THUMBNAIL is this scan's own evidence and no longer stands for
// several captures, and the PRINTING SELECT is this scan's own answer, which is
// what makes "that one was the reverse holo" sayable at all.
//
// The duplicate-merge bump went with the merge. A re-presentation is a new row
// now, and a new row's entrance reveal is already the feedback that bump was.
//
// ── AND IT MUST NOT BE WIDER THAN THE LIST ──────────────────────────────────
//
// "We are able to scroll to the side in the verify list, which feels really bad
// on mobile." The printing `<select>` was the row's half of that: a select's
// intrinsic minimum width is its LONGEST OPTION, and printing display names run
// to "Poké Ball Pattern Reverse Holofoil". As a flex item with the default
// `min-width: auto` it refused to shrink, pushed past the 60 px thumbnail plus
// the row padding, and made the whole list draggable sideways. It is capped and
// allowed to shrink below its content below, and every other flex row in here
// is `min-w-0` + wrappable for the same reason — clipping the overflow at the
// scroller without fixing this would only have hidden the text.
//
// ── THE REMOVE IS IN THE ROW'S OWN CONTROLS (owner session 2026-11-27) ──────
//
// "Verify (9). I had 10 before. Why am I down to nine?" He meant to delete a
// Herdier and removed the Galvantula below it. The remove used to be a 22px ×
// pinned to the row's TOP-RIGHT CORNER — the row's edge, 16px under the stepper
// of the row above. With the list scrolled so the Herdier's top (its name and
// its ×) had gone under the sticky header, the only × beside the half of the
// Herdier still showing was the NEXT row's, directly under the Herdier's
// stepper. That is the × he pressed: it sat at viewport y≈322, which is exactly
// where Galvantula's × is when the list is scrolled to put the Herdier's own ×
// under the header (scanReviewList.mts replays it).
//
// So a row's remove now lives where nothing of another row can be mistaken for
// it: in the row's own control line, beside its own stepper. On a card row it
// IS the stepper's left button once the quantity is one (it already removed the
// row there, silently, while drawn as a minus); a needs-input row, which has no
// stepper, gets "remove" beside "pick a match". Nothing interactive is left at
// a row's top edge.
//
// And it only removes the row that was under the finger when it went down: a
// press on a row that moved in the meantime — or had moved just before (the
// list's `rowsSettled`) — is not honoured. Every remove can be undone besides
// (scan/ui/undoRemove.ts).
import { useEffect, useRef, useState } from 'react'
import { CardImage } from '../../components/CardImage'
import { VariantChip } from '../../components/VariantChip'
import { RarityMark } from '../../components/RarityMark'
import { Icon } from '../../components/Icon'
import { ProgressBar, Spinner } from '../../components/ui'
import { fmtNumber } from '../../lib/format'
import type { ScanMatch } from '../../lib/api'
import { ocrHintLabel } from './identity'
import { revealEntry, staggerReveal } from './motion'
import { DURATION } from '../../lib/motion'
import { printingState } from './printing'
import type { FeedEntry } from './types'
import { AlternatesPopover } from './AlternatesPopover'
import type { VoiceAction } from '../voice/actions'
import { VoicePendingChips } from '../voice/VoiceControls'


/** The ladder rungs that name a card from something printed on it (resolve.ts PRINTED_KEYS). */
const PRINTED_KEY_RUNGS = new Set(['badge+number', 'number+denominator', 'name+number', 'name+denominator'])
function isPrintedKeyRung(r: string | null | undefined): boolean {
  return !!r && PRINTED_KEY_RUNGS.has(r)
}

export function FeedEntryCard({
  entry,
  onQuantityChange,
  onVariantChange,
  onRetryPrintings,
  onCorrect,
  onRemove,
  onDiscard,
  onOpenReject,
  onReport,
  onOpenDetail,
  onPickerOpenChange,
  registerThumbNode,
  voicePending,
  onVoiceCancel,
  rowsSettled,
  current = false,
}: {
  entry: FeedEntry
  /** The scan the camera's "Scanned ✓" pill is about: ringed, so the two read as one (design §3.2). */
  current?: boolean
  onQuantityChange: (id: string, quantity: number) => void
  /** The reader says which PRINTING (same card, different variant) — not to
   *  be confused with `onCorrect`, which replaces the card identity itself. */
  onVariantChange: (id: string, variantId: number) => void
  /** Ask the catalog again for this card's printings after a failed load. */
  onRetryPrintings?: (cardId: string) => void
  onCorrect: (id: string, match: ScanMatch) => void
  /** Drop the row outright. The quantity stepper reaching 0 does this too for
   *  a matched row, but an unresolved row has no stepper, so without an
   *  explicit remove it could be un-clearable. */
  onRemove: (id: string) => void
  /**
   * "Discard and retake" from the needs-input row's own picker.
   *
   * NOT `onRemove`. Both drop the row; only this one is the reader saying "that
   * capture was no good, let me scan it again", which also lets go of the
   * presentation episode watching that card, so the same card held there is
   * taken again. Falls back to `onRemove` when the caller has nothing to let
   * go of (the upload path).
   */
  onDiscard?: (entry: FeedEntry) => void
  /** "Not this card?" from an OPEN row's picker: the family was wrong, so the
   *  row becomes an ordinary needs-input row with the same captures' guesses. */
  onOpenReject?: (id: string) => void
  onReport: (entry: FeedEntry) => Promise<void>
  onOpenDetail: (cardId: string) => void
  /**
   * The picker on this row opened or closed.
   *
   * Reported up because a late OCR narrowing must not rename a row the reader
   * is mid-decision on — the rule `identity.ts` used to enforce with `engaged`
   * while the picker hung off a stack thumbnail. The popover's own open state
   * stays local; only the fact of it travels.
   */
  onPickerOpenChange?: (id: string, open: boolean) => void
  registerThumbNode: (id: string, el: HTMLDivElement | null) => void
  /** Changes the reader SAID about this row that have not applied yet
   *  (scan/voice/actions.ts) — drawn as chips they can still call back. */
  voicePending?: readonly VoiceAction[]
  onVoiceCancel?: (actionId: string) => void
  /** The list's answer to "have the rows been still long enough that a remove
   *  pressed now was aimed at the row under it?" (VerifyFeed). Absent: yes. */
  rowsSettled?: () => boolean
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  /** Where this row was, and whether the list was still, when a remove went down. */
  const pressRef = useRef<{ top: number; settled: boolean; at: number } | null>(null)
  const armRemove = () => {
    pressRef.current = {
      top: rootRef.current?.getBoundingClientRect().top ?? 0,
      settled: rowsSettled?.() ?? true,
      at: performance.now(),
    }
  }
  /**
   * The remove, honoured only for the row the reader aimed at: the press must
   * have come while the list was still, and the row must not have moved
   * between the finger going down and coming up. A keyboard press has no
   * pointer and aims by focus, so it always counts.
   */
  const remove = () => {
    const press = pressRef.current
    pressRef.current = null
    if (press && performance.now() - press.at < 2000) {
      const top = rootRef.current?.getBoundingClientRect().top ?? press.top
      if (!press.settled || Math.abs(top - press.top) > 2) return
    }
    onRemove(entry.id)
  }
  const [popoverOpen, setPopoverOpenState] = useState(false)
  const [reportState, setReportState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')

  const popoverOpenRef = useRef(false)
  const setPopoverOpen = (open: boolean) => {
    popoverOpenRef.current = open
    setPopoverOpenState(open)
    onPickerOpenChange?.(entry.id, open)
  }
  // A row that goes away with its picker open never gets its own close — the
  // reader discarding it from inside the popover is the everyday case. Report it
  // from the unmount too, or the guard upstairs keeps protecting a row that no
  // longer exists. (Before 2026-09-07 this also covered resolution, which
  // changed the row's id and forced a remount; a row keeps its capture id
  // through being named now, so that path closes the popover explicitly.)
  useEffect(
    () => () => {
      if (popoverOpenRef.current) onPickerOpenChange?.(entry.id, false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // The entry's own open reveal — a stable `key={entry.id}` (see VerifyFeed)
  // means this component instance mounts exactly once, when the row is new;
  // an existing row that re-renders (quantity change, variant pick, a RE-SORT
  // that moves it up the list) never remounts, so this never replays for it.
  // That is the whole reason no separate "isNew" prop is threaded down from
  // Scan.tsx, and it is what keeps the 2026-09-07 sort control from playing
  // fifty entrance animations every time the reader changes the order.
  //
  // OPENED BY LAYOUT, NOT BY A SCALE (2026-11-27, design §4.3). The row used to
  // play a scaleY reveal while a courier flew at a rect measured mid-reveal: the
  // owner's "goes away and appears somewhere else". Now the row takes its height
  // at once (the rows below slide down, VerifyFeed's FLIP), fades in, and its
  // text staggers in from 120 ms. Its picture is the courier's to deliver
  // (handoff.ts): hidden until the courier lands on it.
  useEffect(() => {
    if (rootRef.current) {
      revealEntry(rootRef.current)
      staggerReveal(rootRef.current, '.fe-name,.fe-set,.fe-chips,.fe-conf,.fe-row', DURATION.instant)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The picture's cosine on a row the ladder named, else the hash's
  // bit-similarity (`identity.rowMeter`): the meter shows what named the card.
  const pictureMatch = entry.similarity ?? null
  const pct = Math.round((pictureMatch ?? entry.confidence) * 100)
  const selectedVariant = entry.variants.find((v) => v.variantId === entry.variantId)
  // THE PRINTING SLOT (printing.ts). Three states, one policy, and the one the
  // row is in is decided there rather than by a `variants.length > 1` buried in
  // the JSX — which is where the rule used to live, unnamed and untested.
  const printing = printingState(entry)
  // A row the PRINTED-NUMBER ladder named has no phash distance (`-1`), and a
  // meter reading "0% · dist -1" would be inventing a measurement that was never
  // taken. It gets a provenance line instead of a bar.
  const hasPhashOpinion = entry.distance >= 0
  // THE ROW IS A QUESTION, not a card. One test, `feed.isUnresolved`'s, so the
  // amber the reader sees and the row `commit.ts` will skip cannot disagree.
  // IDENTIFIED, PRINTING OPEN (2026-12-05): named at family level —
  // "Lightning Energy" — with one control, "Which printing?". Drawn as a named
  // row, never as "Needs your input".
  const openFamily = !entry.matched && entry.open ? entry.open : null
  const needsInput = !entry.matched && !openFamily
  const ocrHint = ocrHintLabel(entry.identity?.read ?? null)
  // "Remove it" is pending: the row stays, struck through, until the hold ends
  // or the reader says keep. Everything but the voice chip fades — the chip
  // carries the Keep button and must not fade with the row it could save.
  const voiceRemoving = !!voicePending?.some((a) => a.kind === 'remove')
  const fade = voiceRemoving ? 'opacity-50' : ''

  const report = async () => {
    setReportState('sending')
    try {
      await onReport(entry)
      setReportState('sent')
    } catch {
      setReportState('error')
    }
  }

  return (
    <div
      ref={rootRef}
      data-entry-state={needsInput ? 'needs-input' : openFamily ? 'open' : 'identified'}
      data-verified={entry.verified || undefined}
      data-voice-removing={voiceRemoving || undefined}
      data-current-episode={current || undefined}
      data-repeat-of={entry.repeatOf ?? undefined}
      className={`relative flex gap-[10px] rounded-xl border p-[10px] ${current ? 'ring-2 ring-action-primary' : voicePending?.length ? 'ring-1 ring-action-primary/60' : ''} ${
        entry.verified
          ? 'border-change-positive/50 bg-surface-secondary'
          : needsInput
            ? 'border-warning bg-warning/5'
            : 'border-border-default bg-surface-secondary'
      }`}
    >
      {/* THE CAPTURE IS THE TAP TARGET on a needs-input row — "tapping opens the
          picker in place in the list". On a named row the same square opens the
          card's detail sheet, which is what it has always done; the two never
          collide, because a row has an identity or a question, never both. */}
      <div
        ref={(el) => registerThumbNode(entry.id, el)}
        data-thumb-id={entry.id}
        role={needsInput || openFamily ? 'button' : undefined}
        tabIndex={needsInput || openFamily ? 0 : undefined}
        aria-label={needsInput ? 'Identify this capture, or discard it' : openFamily ? `Which ${openFamily.label}?` : undefined}
        // `self-start`: the picture's own size, not the row's height — it is
        // what the hand-off courier lands on (handoff.ts), and a box taller
        // than its picture put the landing 20 px off it.
        className={`relative w-[60px] shrink-0 cursor-pointer self-start overflow-hidden rounded-md shadow-panel ${
          needsInput ? 'ring-2 ring-warning' : ''
        } ${fade}`}
        onClick={() => (needsInput || openFamily ? setPopoverOpen(!popoverOpen) : entry.cardId && onOpenDetail(entry.cardId))}
      >
        {entry.matched && entry.images ? (
          <CardImage low={entry.images.low} high={entry.images.high} alt={entry.name} radius={6} sizes="60px" />
        ) : (
          <img
            src={entry.capturePreviewUrl}
            alt="Captured card, not yet identified"
            className="block w-full"
            style={{ aspectRatio: '63 / 88', objectFit: 'cover' }}
          />
        )}
        {entry.verified && (
          <span
            className="absolute bottom-[3px] right-[3px] flex h-[16px] w-[16px] items-center justify-center rounded-full bg-change-positive text-surface-primary shadow-panel"
            title="Confirmed in swipe review"
          >
            <Icon name="check" size={10} strokeWidth={3} />
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div
          className={`fe-name flex items-center gap-[6px] truncate font-display text-[15px] font-semibold leading-[19px] text-text-primary ${
            voiceRemoving ? `line-through decoration-2 ${fade}` : ''
          }`}
        >
          {entry.matched ? (
            entry.name
          ) : openFamily ? (
            <span data-open-label className="truncate">
              {openFamily.label}
            </span>
          ) : (
            <>
              <span className="inline-flex shrink-0 items-center gap-[3px] rounded-full bg-warning px-[6px] py-[2px] text-[9px] font-extrabold uppercase tracking-wide text-surface-primary">
                <Icon name="alert" size={9} /> you
              </span>
              <span className="truncate">Needs your input</span>
            </>
          )}
        </div>
        <div className={`fe-set flex items-center gap-[6px] text-[12px] text-text-muted ${fade}`}>
          {entry.matched ? (
            <>
              <span className="truncate">
                {entry.setName} · {fmtNumber(entry.number)}
              </span>
              {entry.rarity && (
                <span className="inline-flex shrink-0 items-center gap-[4px] text-text-secondary">
                  <RarityMark rarity={entry.rarity} decorative /> {entry.rarity}
                </span>
              )}
            </>
          ) : openFamily ? (
            <span className="truncate">
              {entry.alternates.length} printing{entry.alternates.length === 1 ? '' : 's'}{' '}
              {openFamily.kind === 'energy-type' ? 'of this energy' : 'share this picture'}
            </span>
          ) : (
            <span className="truncate">
              {/* WHAT THE SCANNER GOT, in the reader's own terms. The OCR read is
                  the single most useful thing to hand them here — it is printed
                  on the card they are holding and they can check it in a second
                  — so it leads when there is one, quoted as evidence rather
                  than stated as a finding (`ocrHintLabel`). */}
              {ocrHint ? `Tap to identify · ${ocrHint}` : 'No confident match — tap to identify'}
            </span>
          )}
        </div>

        {/* SAME AS LAST SCAN (2026-11-27). The scanner took this card again
            after something broke its view of it — a hand over it, the phone
            away and back — and identity named it the card before. It may be a
            real second copy (kept, zero taps) or the same card seen twice (the
            × on this row, or Undo in the camera's pill). Advisory: a wrong
            chip, never a lost card. */}
        {entry.repeatOf && (
          <div data-repeat-chip className="fe-chips mt-[3px] flex">
            <span className="inline-flex h-[22px] items-center gap-[4px] rounded-full bg-action-primary/15 px-[8px] text-[11px] font-bold text-action-primary-strong">
              <Icon name="copy" size={11} /> Same as last scan
            </span>
          </div>
        )}

        {/* WHICH PRINTING — the slot the 2026-09-05 ruling puts on the row:
            "variant resolve happens there". `detecting` is the state the
            server-side variant pass will land in and nothing enters it today
            (printing.ts); `needs-pick` is where every multi-printing row starts,
            because nothing in the scanner can tell a reverse holo from its
            normal printing; `resolved` is the chip, and a single printing goes
            straight there — a select with one option is furniture that teaches
            the reader to stop reading the row. */}
        {/* THE OPEN ROW'S ONE CONTROL: the same look as a printing select,
            opening the picker of this family's printings. */}
        {openFamily && (
          <div data-printing="open" className={`fe-chips mt-[3px] flex flex-wrap items-center gap-[6px] ${fade}`}>
            <button
              type="button"
              onClick={() => setPopoverOpen(!popoverOpen)}
              className="h-[26px] min-w-0 max-w-full truncate rounded-full border border-warning/60 bg-surface-primary px-[10px] text-[12px] text-text-body"
            >
              Which printing?
            </button>
            <span className="text-[11px] font-semibold text-warning">pick a printing</span>
          </div>
        )}
        {/* NO PRINTINGS YET (2026-12-06): a named row is never left without a
            printing control and without saying why. Loading, or failed with a
            retry; Add waits for it either way (feed.ts needsPrinting). */}
        {entry.matched && !openFamily && entry.cardId && entry.variants.length === 0 && entry.printingsLoad !== 'empty' && (
          <div data-printing={entry.printingsLoad === 'failed' ? 'failed' : 'loading'} className={`fe-chips mt-[3px] flex flex-wrap items-center gap-[6px] ${fade}`}>
            {entry.printingsLoad === 'failed' ? (
              <>
                <button
                  type="button"
                  onClick={() => entry.cardId && onRetryPrintings?.(entry.cardId)}
                  className="h-[26px] rounded-full border border-warning/60 bg-surface-primary px-[10px] text-[12px] text-text-body"
                >
                  Retry printings
                </button>
                <span className="text-[11px] font-semibold text-warning">couldn’t load printings</span>
              </>
            ) : (
              <span className="inline-flex h-[26px] items-center gap-[6px] rounded-full bg-surface-tertiary px-[9px] text-[12px] text-text-muted">
                <Spinner inline size={12} /> Loading printings…
              </span>
            )}
          </div>
        )}
        {entry.matched && printing === 'detecting' && (
          <div
            data-printing="detecting"
            className="fe-chips mt-[3px] inline-flex h-[26px] items-center gap-[6px] rounded-full bg-surface-tertiary px-[9px] text-[12px] text-text-muted"
          >
            <Spinner inline size={12} /> Detecting printing…
          </div>
        )}
        {entry.matched && printing === 'needs-pick' && (
          <div data-printing="needs-pick" className={`fe-chips mt-[3px] flex flex-wrap items-center gap-[6px] ${fade}`}>
            {/* `min-w-0 max-w-full truncate` is the fix for the 2026-09-07
                sideways-scroll ruling (see the file header): a select's
                intrinsic min-content width is its longest option, and printing
                names are long enough to push this row past the viewport. It
                shrinks now, and the label beside it wraps under rather than
                widening the row.

                NOTHING IS SHOWN AS CHOSEN until the reader chooses (2026-12-05).
                The select used to sit on the primary printing, and a `<select>`
                fires no change event when the option tapped is the one already
                showing — so a reader holding a Normal copy, the commonest
                printing there is, tapped "Normal" and the row stayed orange.
                The placeholder makes every printing, the primary included, a
                real pick. */}
            <select
              value=""
              aria-label={`Printing of ${entry.name}`}
              onChange={(ev) => onVariantChange(entry.id, Number(ev.target.value))}
              className="h-[26px] min-w-0 max-w-full truncate rounded-full border border-warning/60 bg-surface-primary px-[8px] text-[12px] text-text-body"
            >
              <option value="" disabled>
                Which printing?
              </option>
              {entry.variants.map((v) => (
                <option key={v.variantId} value={v.variantId}>
                  {v.displayName}
                </option>
              ))}
            </select>
            <span className="text-[11px] font-semibold text-warning">pick a printing</span>
          </div>
        )}
        {entry.matched && printing === 'resolved' && selectedVariant && (
          <div data-printing="resolved" className={`fe-chips mt-[3px] ${fade}`}>
            <VariantChip
              variant={{
                kind: selectedVariant.kind,
                displayName: selectedVariant.displayName,
                tier: selectedVariant.tier,
                isPrimary: selectedVariant.isPrimary,
              }}
            />
          </div>
        )}

        {voicePending?.length && onVoiceCancel ? (
          <VoicePendingChips entry={entry} actions={voicePending} onCancel={onVoiceCancel} />
        ) : null}

        {entry.matched && (hasPhashOpinion || pictureMatch != null) && (
          <div className={`fe-conf mt-[4px] ${fade}`}>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-text-muted">Match</span>
              <span className="font-extrabold text-text-primary">
                {pct}%
                {pictureMatch == null && <span className="font-normal text-text-muted"> · dist {entry.distance}</span>}
              </span>
            </div>
            <ProgressBar pct={pct} height={5} fill={pct >= 95 ? 'var(--color-change-positive)' : 'var(--color-action-brand)'} />
          </div>
        )}
        {/* WHAT NAMED IT, said only when true (2026-12-05, O5): a reader's
            pick is theirs, and "the printed number" only when a printed-key
            rung named the card. */}
        {entry.matched && entry.namedBy === 'reader' && (
          <div className={`fe-conf mt-[4px] text-[11px] text-text-muted ${fade}`}>You picked this card</div>
        )}
        {entry.matched && entry.namedBy !== 'reader' && !hasPhashOpinion && pictureMatch == null && isPrintedKeyRung(entry.resolvedBy) && (
          <div className={`fe-conf mt-[4px] text-[11px] text-text-muted ${fade}`}>Matched from the printed number</div>
        )}

        {/* Wrappable, and the stepper is the part that must not shrink: at
            390 px "pick a match" + "report" + the stepper is within a few pixels
            of the column, and a rarity or a long card name earlier in the row
            can spend those pixels. It wraps instead of widening the list. */}
        <div className={`fe-row mt-[6px] flex flex-wrap items-center justify-between gap-x-[8px] gap-y-[6px] ${fade}`}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-[10px] gap-y-[4px]">
            {/* A needs-input row ALWAYS offers this, even when `/scan` came back
                with nothing to offer: the picker is also where "discard and
                retake" lives, and a capture with no candidates is exactly the
                one the reader most needs a way out of. A named row only offers
                it when there is something to swap to. */}
            {!openFamily && (needsInput || entry.alternates.length > 0) && (
              <button
                type="button"
                onClick={() => setPopoverOpen(!popoverOpen)}
                className="text-[12px] font-semibold text-link underline decoration-1 underline-offset-2 hover:text-link-hover"
              >
                {entry.matched ? 'wrong card?' : 'pick a match'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void report()}
              disabled={reportState === 'sending' || reportState === 'sent'}
              title="Flag this capture for review"
              className="flex items-center gap-[3px] text-[11px] text-text-muted hover:text-text-secondary disabled:opacity-70"
            >
              <Icon name="bug" size={12} />
              {reportState === 'sent' ? 'reported' : reportState === 'sending' ? 'sending…' : reportState === 'error' ? 'retry' : 'report'}
            </button>
            {/* A row with no stepper still has to be clearable — and its remove
                sits in this line, the row's own, never on its edge. */}
            {!entry.matched && (
              <button
                type="button"
                aria-label="Remove this capture"
                data-row-remove
                onPointerDown={armRemove}
                onClick={remove}
                className="flex items-center gap-[3px] text-[11px] text-text-muted hover:text-text-secondary"
              >
                <Icon name="close" size={12} />
                remove
              </button>
            )}
          </div>
          {entry.matched && (
            <div className="ml-auto inline-flex h-[28px] shrink-0 items-center overflow-hidden rounded-full border border-border-default bg-surface-primary">
              {/* THE LEFT BUTTON REMOVES THE ROW AT ONE, and says so. It always
                  did remove it there — drawn as a minus, which is how a reader
                  takes a card out of the batch without meaning to. */}
              {entry.quantity > 1 ? (
                <button
                  type="button"
                  aria-label={`One fewer ${entry.name}`}
                  onClick={() => onQuantityChange(entry.id, entry.quantity - 1)}
                  className="grid h-[26px] w-[28px] place-items-center text-text-secondary hover:bg-surface-tertiary hover:text-text-primary"
                >
                  −
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`Remove ${entry.name}`}
                  title="Remove"
                  data-row-remove
                  onPointerDown={armRemove}
                  onClick={remove}
                  className="grid h-[26px] w-[28px] place-items-center text-text-secondary hover:bg-surface-tertiary hover:text-text-primary"
                >
                  <Icon name="close" size={12} />
                </button>
              )}
              <span className="min-w-[26px] text-center text-[14px] font-bold tabular-nums text-text-primary">
                {entry.quantity}
              </span>
              <button
                type="button"
                aria-label={`One more ${entry.name}`}
                onClick={() => onQuantityChange(entry.id, entry.quantity + 1)}
                className="grid h-[26px] w-[28px] place-items-center text-text-secondary hover:bg-surface-tertiary hover:text-text-primary"
              >
                +
              </button>
            </div>
          )}
        </div>
      </div>

      {popoverOpen && (
        <AlternatesPopover
          matches={entry.alternates}
          currentCardId={entry.cardId}
          onPick={(m) => {
            onCorrect(entry.id, m)
            setPopoverOpen(false)
          }}
          onClose={() => setPopoverOpen(false)}
          // THE SAME PICKER THE STACK USED TO OPEN, in the place the capture now
          // lives. Same component, same three slots — title, the OCR hint chip,
          // and the way out — so the ask cannot drift between the two rulings.
          title={needsInput ? 'Which card is this?' : openFamily ? `Which ${openFamily.label}?` : undefined}
          // The catalogue search box (O4, 2026-12-05): the way to a card no
          // group offers. The read is a chip beside it, no longer drawn with a
          // search icon that looked like an input and was not one.
          searchable
          hint={
            needsInput && ocrHint ? (
              <div className="mx-[6px] mb-[6px] inline-flex items-center gap-[5px] rounded-full bg-surface-tertiary px-[8px] py-[3px] text-[11px] font-semibold text-text-secondary">
                {ocrHint}
              </div>
            ) : null
          }
          footer={
            openFamily ? (
              <div className="mt-[4px] flex border-t border-divider-subtle pt-[6px]">
                <button
                  type="button"
                  data-open-not-this
                  onClick={() => {
                    setPopoverOpen(false)
                    onOpenReject?.(entry.id)
                  }}
                  className="flex flex-1 items-center justify-center gap-[6px] rounded-lg p-[7px] text-[12px] font-semibold text-text-muted hover:bg-surface-tertiary hover:text-text-primary"
                >
                  Not this card?
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false)
                    if (onDiscard) onDiscard(entry)
                    else onRemove(entry.id)
                  }}
                  className="flex flex-1 items-center justify-center gap-[6px] rounded-lg p-[7px] text-[12px] font-semibold text-text-muted hover:bg-surface-tertiary hover:text-text-primary"
                >
                  <Icon name="close" size={12} /> Discard and retake
                </button>
              </div>
            ) : needsInput ? (
              <div className="mt-[4px] border-t border-divider-subtle pt-[6px]">
                {entry.alternates.length === 0 && (
                  <p className="px-[6px] pb-[6px] text-[11px] text-text-muted">
                    The matcher had no guesses for this one.
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPopoverOpen(false)
                    if (onDiscard) onDiscard(entry)
                    else onRemove(entry.id)
                  }}
                  className="flex w-full items-center justify-center gap-[6px] rounded-lg p-[7px] text-[12px] font-semibold text-text-muted hover:bg-surface-tertiary hover:text-text-primary"
                >
                  <Icon name="close" size={12} /> Discard and retake
                </button>
              </div>
            ) : null
          }
        />
      )}
    </div>
  )
}
