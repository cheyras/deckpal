// THE TRAY'S MODEL (owner request 2026-12-06): what each thumbnail in the strip
// under the camera is, and which badge it wears. Pure, so the states the owner
// named are a claim a test can hold the code to.
//
// "It needs to be very clear visually that like, okay, this was captured, it's
// waiting, and these ones are currently being processed. These ones have been
// processed." One thumbnail per capture, newest at the LEFT, from the shutter to
// the commit: first as a capture still being worked on (the stack), then, on the
// same key and in the same place, as the row it became (the feed).
import { isUnresolved, needsPrinting } from './feed'
import type { FeedEntry, StackItem } from './types'

/**
 * The thumbnail's state, which is its corner badge.
 *
 *   queued          captured, waiting its turn (processingQueue.ts): a muted
 *                   clock. Calm, never red or amber: nothing is wrong.
 *   processing      being identified, or its printings are loading: a spinner.
 *   done            named, and nothing left to decide: a green tick.
 *   needs-you       nothing could name it: an amber question mark.
 *   needs-printing  named, but which printing is open: a printing mark.
 */
export type TrayState = 'queued' | 'processing' | 'done' | 'needs-you' | 'needs-printing'

export interface TrayItem {
  /** The capture's id, which is also its row's id: the key the thumbnail keeps from shutter to commit. */
  id: string
  /** A row the reader can open, or a capture still on its way. */
  kind: 'capture' | 'row'
  state: TrayState
  /** The reader's own capture. */
  previewUrl: string
  /** The resolved card's catalog art (its smallest tier), once named. */
  art: { low: string; high: string } | null
  /** The name to say for it (aria), when there is one. */
  name: string | null
  /** "Same card again": flagged as a repeat of the scan before (repeat.ts), or being asked about. */
  repeat: boolean
  /** Its courier is still flying to the tray: the slot holds its place, hidden (handoff.ts). */
  arriving: boolean
  capturedAt: number
}

/** A capture's state from its identity race and its place in the processing queue. */
export function captureState(item: Pick<StackItem, 'identity' | 'queued'>): TrayState {
  if (item.queued) return 'queued'
  switch (item.identity.phase) {
    case 'confident':
      return 'done'
    case 'needs-you':
      return 'needs-you'
    case 'open':
      return 'needs-printing'
    default:
      return 'processing'
  }
}

/** A row's state: what it still needs from the reader before Add, if anything. */
export function rowState(row: FeedEntry): TrayState {
  if (isUnresolved(row)) return 'needs-you'
  // Printings still loading: the card is named but the answer to "which
  // printing?" is not in yet. Shown as work in progress, not as a question.
  if (!row.open && row.cardId && row.variants.length === 0 && !row.printingsLoad) return 'processing'
  if (needsPrinting(row)) return 'needs-printing'
  return 'done'
}

/**
 * The strip, newest first: every capture still being processed and every row,
 * one thumbnail each. A capture that has become a row is the row (they share an
 * id), which is what lets the thumbnail swap its picture in place.
 */
export function trayItems(stack: readonly StackItem[], feed: readonly FeedEntry[], askingId: string | null = null): TrayItem[] {
  const out = new Map<string, TrayItem>()
  for (const s of stack) {
    out.set(s.id, {
      id: s.id,
      kind: 'capture',
      state: captureState(s),
      previewUrl: s.previewUrl,
      art: null,
      name: s.identity.match?.name ?? null,
      repeat: s.id === askingId,
      arriving: !!s.arriving,
      capturedAt: s.capturedAt,
    })
  }
  for (const r of feed) {
    out.set(r.id, {
      id: r.id,
      kind: 'row',
      state: rowState(r),
      previewUrl: r.capturePreviewUrl,
      art: r.cardId && r.images ? r.images : null,
      name: r.cardId ? r.name : (r.open?.label ?? null),
      repeat: !!r.repeatOf,
      arriving: false,
      capturedAt: r.capturedAt,
    })
  }
  // Newest at the left. Ties (one millisecond) keep the later insertion first.
  return [...out.values()].map((it, i) => ({ it, i })).sort((a, b) => b.it.capturedAt - a.it.capturedAt || b.i - a.i).map((x) => x.it)
}

/** What the badge says, for a screen reader and the thumbnail's label. */
export const TRAY_STATE_LABEL: Record<TrayState, string> = {
  queued: 'Captured, waiting its turn',
  processing: 'Identifying',
  done: 'Identified',
  'needs-you': 'Needs you to say which card',
  'needs-printing': 'Needs a printing picked',
}
