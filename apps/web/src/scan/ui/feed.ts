// THE LIST'S OWN RULES — what a row is, what the reader has to be told before
// the batch is written, and what the write folds back together at the end.
//
// ── WHY THIS FILE EXISTS, AND WHY IT EXISTS NOW ─────────────────────────────
//
// The 2026-09-06 owner ruling, verbatim: "I do not like the change where ones
// that need my input stay in the side. If the resolution is 'needs your input'
// they should still go down to the list."
//
// That reversed the placement half of 2026-09-05 (which parked an unnamed
// capture on the camera as a needs-you thumbnail) and kept its timing half: a
// capture still WAITS in the stack until the race settles, and nothing flies
// while it is pending. What changed is where a needs-you capture settles TO —
// the list, as a marked row, beside the cards that did identify.
//
// The consequence for this codebase is that three rules which used to be about
// the STACK are now about the LIST, and all three were living inside a
// 1,400-line route component where nothing could hold them to anything:
//
//   the arrival rule       every capture lands as its own row (2026-09-07 —
//                          see below); nothing merges into anything.
//   the resolution rule    the reader naming a needs-input row turns it into a
//                          normal row — in place, still one scan, still one row.
//   the commit gate        which rows are still unresolved, and what to ask
//                          about them before writing the batch.
//
// ── THE 2026-09-07 RULING: EVERY SCAN IS ITS OWN ROW ────────────────────────
//
// The owner, from a phone field test, verbatim: "When I scan a normal, then
// scan a reverse holofoil of the same card, there is currently no way to then
// say that one of them was one printing and one of them is another. Probably
// makes sense to separate every scan into different inline items in the list."
//
// This deletes the rule the previous three paragraphs were mostly ABOUT. Until
// now two captures of one card were one row keyed on `cardId`, on the reasoning
// that nothing in the scanner can tell one printing from another (`printing.ts`)
// so both captures were the same evidence and the reader should pick the
// printing once. The field test found the hole in that: the two captures are
// only the same evidence to the MACHINE. The reader is holding two physically
// different cards, and the merged row gave them exactly one printing selector
// for two answers — the reverse holo was unsayable.
//
// So the key is gone entirely, and it is worth being precise about what
// replaces it: nothing. A row is not "a card in the batch" any more, it is ONE
// PHYSICAL SCAN — its own thumbnail (the evidence for that scan, and only that
// scan), its own printing selector, its own quantity stepper. The stepper stays
// per-row because a reader who really does have a stack of five identical cards
// should not have to present all five; that is now their explicit statement
// rather than something the list inferred for them.
//
// Two things follow, and both are load-bearing:
//
//   * `FeedEntry.id` is a CAPTURE id, not a card id. It was `identity.cardId`
//     for a named row precisely so the merge could find its target; with no
//     merge there is no target to find, and reusing a card id across two rows
//     would collide as a React key. `Scan.tsx` mints it from `StackItem.id`.
//   * IDENTICAL ROWS ARE FOLDED AT COMMIT TIME, not at scan time. Ten scans of
//     one printing must not become ten `+1` lines in the write — see
//     `foldCommitLines` at the bottom of this file, which is the one place that
//     re-collapses what the list deliberately keeps apart. Two rows of the same
//     card with DIFFERENT printings fold to nothing, because they are two
//     different variant ids, which is the entire point of the ruling.
//
// They are pure and they are here so `__tests__/feed.test.ts` and
// `__tests__/commitGate.test.ts` drive the SHIPPING rule rather than a
// re-statement of it. Nothing in this file imports a client of any kind — the
// same discipline `identity.ts`, `printing.ts` and `resolveFields.ts` are under,
// and for the same reason: a rule about what the reader is owed should be
// answerable by a test that does not need a network.
import type { ScanMatch } from '../../lib/api'
import { printingState, type PrintingCandidate } from './printing'
import type { FeedEntry } from './types'

/**
 * A row nobody has named yet.
 *
 * `cardId === null` and nothing else. It is the same question `commit.ts` asks
 * before the write ("a row with `cardId === null` cannot commit") and the same
 * one `FeedEntryCard` asks before drawing the amber marker, so the list cannot
 * show a row as resolved that the write would then skip.
 *
 * Deliberately NOT `identity.phase === 'needs-you'`. By the time a capture is a
 * row its race is over and the reducer no longer owns it; a row can also become
 * unresolved-shaped by routes the race never saw at all (the upload fallback).
 * The list's own field is the honest test.
 */
export function isUnresolved(row: { cardId: string | null; open?: unknown }): boolean {
  // An OPEN row (2026-12-05) is named at family level: it does not need the
  // reader to say what the card is, only which printing (`needsPrinting`).
  return row.cardId === null && !row.open
}

/** The same question by the name the plan gives it: no card and no family. */
export const needsIdentity = isUnresolved

/** How many rows are still waiting on the reader to say what the card is. */
export function unresolvedCount(rows: readonly { cardId: string | null; open?: unknown }[]): number {
  return rows.reduce((n, r) => n + (isUnresolved(r) ? 1 : 0), 0)
}

/**
 * The row "Go back to them" should put the reader in front of.
 *
 * The FIRST in the order it is HANDED, not the oldest capture: the reader is
 * about to be scrolled to this id, so "first" has to mean first the way the
 * screen means it — and since 2026-09-07 the screen's order is the reader's
 * choice (`sort.ts`). `Scan.tsx` therefore passes the SORTED view here, not the
 * raw feed, so the row this names is the top one they will actually see.
 */
export function firstUnresolvedId(rows: readonly { id: string; cardId: string | null; open?: unknown }[]): string | null {
  return rows.find(isUnresolved)?.id ?? null
}

/**
 * What the header chip says.
 *
 * Two numbers that used to be one number and `entries.length`, which was honest
 * only while a row was a card. It is not one any more, so:
 *
 *   `cards`   every physical card the batch will add — the quantity sum, which
 *             is what the write will actually apply and what the Add button
 *             counts.
 *   `unique`  distinct CARDS, not rows. Ten scans of one printing are one
 *             unique card; a normal and its reverse holo are also one, because
 *             "unique" here means the catalog entry, not the printing.
 *
 * An unresolved row counts as its own unique, one each: `cardId === null` is not
 * an identity two rows can share (the same reasoning the old merge rule refused
 * to collapse them under), so collapsing them in the COUNT would tell the reader
 * they scanned one thing when they scanned four.
 */
export function feedTotals(rows: readonly { cardId: string | null; quantity: number; name?: string }[]): {
  cards: number
  unique: number
  /** The cards the batch holds more than one copy of, most copies first —
   *  what the header names instead of a bare "unique" count. */
  repeated: { name: string; copies: number }[]
} {
  const named = new Map<string, { name: string; copies: number }>()
  let cards = 0
  let unnamed = 0
  for (const r of rows) {
    cards += r.quantity
    if (r.cardId === null) {
      unnamed += 1
      continue
    }
    const seen = named.get(r.cardId)
    if (seen) seen.copies += r.quantity
    else named.set(r.cardId, { name: r.name ?? '', copies: r.quantity })
  }
  const repeated = [...named.values()]
    .filter((c) => c.copies > 1)
    .sort((a, b) => b.copies - a.copies || a.name.localeCompare(b.name))
  return { cards, unique: named.size + unnamed, repeated }
}

/**
 * The header chip's second half (owner session 2026-11-27, pin 7).
 *
 * It said "9 cards · 8 unique", and the owner had to stop: "What does eight
 * unique… Do I have 2 of the same card? Oh, yes, I have 2 Durants." The number
 * was right and it answered a question nobody asks. What the reader wants from
 * it is WHICH card is there twice — that is how a double scan gets caught — so
 * it says so:
 *
 *   no card twice            nothing; "9 cards" is the whole story
 *   one or two cards repeat  their names: "2× Durant", "2× Durant, 2× Herdier"
 *   more than that           how many extra copies: "5 duplicates"
 *
 * Unnamed rows never count as copies of each other (see `feedTotals`).
 */
export function repeatedLabel(totals: { cards: number; unique: number; repeated: readonly { name: string; copies: number }[] }): string | null {
  const { repeated } = totals
  if (repeated.length === 0) return null
  if (repeated.length <= 2 && repeated.every((c) => c.name)) return repeated.map((c) => `${c.copies}× ${c.name}`).join(', ')
  const extra = totals.cards - totals.unique
  return `${extra} duplicate${extra === 1 ? '' : 's'}`
}

/**
 * The chip's short form, for when the named one does not fit (2026-12-05, O7:
 * "17 cards · 2× Li…" was cut mid-word): "1 repeated", never a word cut.
 */
export function repeatedShort(totals: { cards: number; unique: number; repeated: readonly unknown[] }): string | null {
  if (totals.repeated.length === 0) return null
  return `${totals.cards - totals.unique} repeated`
}

// ── THE REMOVAL RULE (owner session 2026-11-27) ─────────────────────────────
//
// "Verify (9). I had 10 before. Why am I down to nine?" A tap meant for one row
// removed another, instantly and silently, and the only way back was to find
// the card and scan it again. Every destructive remove in the scanner now goes
// through these two, so the one that took a row can always put it back.

/** A row that left the list, and where it was — enough to put it back. */
export interface RemovedRow {
  row: FeedEntry
  /** Its index in SCAN order (the feed array), not in whatever the screen was sorted by. */
  index: number
}

/** Take one row out. The same array back, and `null`, when it is not there. */
export function takeRow(feed: FeedEntry[], rowId: string): { feed: FeedEntry[]; removed: RemovedRow | null } {
  const index = feed.findIndex((e) => e.id === rowId)
  if (index < 0) return { feed, removed: null }
  return { feed: [...feed.slice(0, index), ...feed.slice(index + 1)], removed: { row: feed[index]!, index } }
}

/**
 * Undo: the row goes back to its own place in scan order, exactly as it was —
 * same id, printing, quantity and capture. Its place is clamped to the list as
 * it is now (rows before it may have gone too). Restoring a row that is already
 * back is a no-op, so a double-tapped Undo cannot make two of it.
 */
export function restoreRow(feed: FeedEntry[], removed: RemovedRow): FeedEntry[] {
  if (feed.some((e) => e.id === removed.row.id)) return feed
  const at = Math.min(removed.index, feed.length)
  return [...feed.slice(0, at), removed.row, ...feed.slice(at)]
}

// ── THE ARRIVAL RULE ────────────────────────────────────────────────────────

/**
 * A capture has landed. ONE NEW ROW, always — 2026-09-07's "separate every scan
 * into different inline items in the list".
 *
 * There is nothing left to decide here, and that is the point of keeping the
 * function: the merge this used to do was the rule the ruling overturned, and a
 * caller that reaches straight for `setFeed((prev) => [...prev, entry])` is a
 * caller that can quietly grow a second opinion about it later. It stays the one
 * door into the list, with a test on it.
 *
 * The array is in SCAN ORDER, oldest first: the canonical order the rest of the
 * screen sorts FROM (`sort.ts`). The array order is what a re-sort has to be
 * able to return to, and reconstructing it from timestamps would break the
 * moment two captures landed in the same millisecond.
 *
 * IN SCAN ORDER EVEN WHEN THEY SETTLE OUT OF IT (2026-11-27). Rows arrive when
 * their identity settles, and a slow first card can settle after a fast second
 * one; appending put it ABOVE the second in the newest-first bin, so the
 * courier flew past the row it had just delivered (design §4.4). So an arrival
 * goes in after every row shuttered at or before it — the end of the array, in
 * every case where capture order and settle order agree.
 */
export function addArrival(feed: readonly FeedEntry[], arrival: FeedEntry): FeedEntry[] {
  let i = feed.length
  while (i > 0 && feed[i - 1]!.capturedAt > arrival.capturedAt) i--
  return [...feed.slice(0, i), arrival, ...feed.slice(i)]
}

// ── THE RESOLUTION RULE ─────────────────────────────────────────────────────

/**
 * The reader has named a row — from the needs-input row's own picker, from a
 * matched row's "wrong card?", or from a late OCR narrowing.
 *
 * IN PLACE, AND ONLY THIS ROW. It was a merge until 2026-09-07 and could not
 * stay one: if a confident second capture of a card no longer joins the first,
 * then the reader naming the fourteenth row as a card already in row three must
 * not join it either, or the two paths would disagree about what a row is — and
 * worse, the reader would have just been robbed of the printing selector they
 * opened the picker to reach.
 *
 * The row keeps its own `id`, which is its CAPTURE's id. It used to take the
 * card's, so the merge could find it; taking one now would collide with any
 * other row of the same card and hand React two children with one key.
 *
 * `markVerified` is true only for a correction made in swipe review, matching
 * `FeedEntry.verified`'s contract: verified means confirmed BY SWIPE, not merely
 * edited. The list's own pickers leave it false.
 */
export function resolveRow(
  feed: FeedEntry[],
  rowId: string,
  match: ScanMatch & { similarity?: number | null },
  markVerified = false,
  /** Who named it now: the reader's pick by default; the ladder's late answer passes its own. */
  provenance: { namedBy: 'phash' | 'ladder' | 'reader'; resolvedBy: string | null } = { namedBy: 'reader', resolvedBy: null },
): FeedEntry[] {
  // The SAME array back, not a copy, when there is nothing to change: the reader
  // can pick from a popover on a row that was removed a frame ago, and
  // re-rendering the whole list to say "nothing happened" would replay every
  // row's FLIP for no reason.
  if (!feed.some((e) => e.id === rowId)) return feed

  return feed.map((e) =>
    e.id === rowId
      ? {
          ...e,
          cardId: match.cardId,
          matched: true,
          name: match.name,
          setName: match.setName,
          setId: match.setId,
          number: match.number,
          rarity: match.rarity,
          images: match.images,
          confidence: match.confidence,
          distance: match.distance,
          // A ladder correction's picture match (`identity.rowMeter`); a pick
          // or a hash answer carries none.
          similarity: match.similarity ?? null,
          namedBy: provenance.namedBy,
          resolvedBy: provenance.resolvedBy,
          variantId: null,
          variants: [],
          // A different card has different printings, so the previous row's
          // pick means nothing here — the slot goes back to needs-pick once the
          // new card's variants land.
          printingPicked: false,
          // THE RACE'S RECORD IS SPENT. It rode the row only so the reader's
          // answer could be attributed to the capture that asked the question
          // (`identityRecord`); a named row is not asking one any more, and
          // leaving it attached would keep drawing the amber marker.
          identity: null,
          // Named now: an open row's family question is answered by the pick.
          open: null,
          verified: markVerified,
        }
      : e,
  )
}

/**
 * May a late machine answer (the ladder's resolve, landing after the row was
 * named) still rename this row? Only while no human has touched it:
 *
 *   * `verified` — confirmed in swipe;
 *   * `namedBy === 'reader'` — the reader picked this card, confirmed or not.
 *     Swipe's Change no longer marks the row verified (Confirm is its own
 *     step), so without this a confident answer that came back late could
 *     replace the card the reader just chose and clear its printing;
 *   * `quantity !== 1` — merged, or the stepper was used.
 *
 * The one rule `ocrNarrow.narrowedIdentity` applies; here so plain node can
 * test it.
 */
export function acceptsLateCorrection(entry: Pick<FeedEntry, 'verified' | 'namedBy' | 'quantity'>): boolean {
  if (entry.verified) return false
  if (entry.namedBy === 'reader') return false
  return entry.quantity === 1
}

// ── THE GATE IN FRONT OF THE BATCH COMMIT ───────────────────────────────────
//
// 2026-09-05 ruling: "batch commit reminds [about unresolved ones]". Still true,
// and it is now a question about the LIST — the captures it protects are rows
// the reader can see, which is what the 2026-09-06 reversal bought.
//
// That makes the reminder weaker medicine than it was and it is still worth
// having. Under the previous ruling the drop was invisible by construction (the
// unnamed captures were on a camera Step 2 does not render); now the rows are
// right there, but "Add 12 cards" on a list of fourteen still silently leaves
// two behind, and the count in the button is not an explanation of which two.
//
// ONE ACKNOWLEDGEMENT, NOT A BLOCKER. "Yes, those two were card backs" is a
// perfectly good answer, and the 2026-09-05 ruling is explicit that unresolved
// captures never block the reader.
//
// It lives here rather than in `commit.ts` because that module holds the API
// client, and a rule about what the reader has to be told before their session
// ends should be answerable by a test that does not need one.

export interface CommitGate {
  /** May the write run now? */
  proceed: boolean
  /** How many rows in the list are still unnamed. */
  unresolved: number
  /** What to ask, or null when there is nothing to ask about. */
  prompt: string | null
  /** Named rows whose printing the reader still has to pick (present only when > 0). */
  pickPrintings?: number
  /** The first of them, to scroll to. */
  firstRowId?: string
}

/** What the gate reads of a row. Printing fields are optional so a bare `{ cardId }` still counts. */
export interface GateRow {
  id?: string
  cardId: string | null
  variants?: readonly PrintingCandidate[]
  printingPicked?: boolean
  variantId?: number | null
  /** See FeedEntry.printingsLoad. */
  printingsLoad?: 'failed' | 'empty' | null
  /** An "identified, which printing?" row (WI-8): named at family level, not yet a card. */
  open?: { kind: string; label: string } | null
}

/**
 * Does this row still need the reader to pick its printing before it can be
 * added? (2026-12-05 owner ruling, O3: Add waits for every printing.) A named
 * row with more than one deciding printing and no pick, or an open row.
 */
export function needsPrinting(row: GateRow): boolean {
  if (row.open) return true
  if (row.cardId === null) return false
  if (row.variantId != null && row.printingPicked) return false
  // A NAMED ROW WHOSE PRINTINGS HAVE NOT LOADED (2026-12-06) waits too: it used
  // to read as resolved (nothing to pick from), show no picker, pass this gate,
  // and then be refused by commit.ts as "needs a printing" with no way to give
  // one. Only a card the catalog has no printings for at all goes through.
  if (row.variantId == null && row.variants !== undefined && row.variants.length === 0 && row.printingsLoad !== 'empty') return true
  return printingState({ detectingPrinting: false, variants: row.variants ?? [], printingPicked: !!row.printingPicked }) === 'needs-pick'
}

/** The rows still needing a printing pick, in list order. */
export function printingsToPick<T extends GateRow>(rows: readonly T[]): T[] {
  return rows.filter(needsPrinting)
}

export function commitGate(rows: readonly GateRow[], acknowledged: boolean, hasVoiceWarnings = false): CommitGate {
  const unresolved = unresolvedCount(rows)
  if (hasVoiceWarnings) return { proceed: false, unresolved, prompt: null }
  // ADD WAITS FOR EVERY PRINTING (2026-12-05). Checked before the "commit
  // without them?" question: that one is about unnamed scans, which may be
  // left behind; a named card is never added at a printing nobody chose.
  const pick = printingsToPick(rows)
  if (pick.length) return { proceed: false, unresolved, prompt: null, pickPrintings: pick.length, firstRowId: pick[0]!.id }
  if (unresolved === 0) return { proceed: true, unresolved: 0, prompt: null }
  return {
    proceed: acknowledged,
    unresolved,
    prompt: `${unresolved} scan${unresolved === 1 ? '' : 's'} unresolved — commit without them?`,
  }
}

// ── PUTTING BACK TOGETHER WHAT THE LIST KEPT APART ──────────────────────────

/** One line of the collection write: a printing, and how many of it. */
export interface CommitLine {
  variantId: number
  delta: number
}

/**
 * What a batch write added, for the toast (2026-12-05, F09/F29): `cards` is the
 * sum of the copies sent, which is what the Add button counted; `applied` is
 * the server's count of LINES (one per printing after folding). When fewer
 * lines were applied than sent, the number of cards is not known: `complete`
 * is false and the toast says "some".
 */
export function commitCounts(items: readonly { delta: number }[], applied: number): { applied: number; cards: number; complete: boolean } {
  return { applied, cards: items.reduce((n, l) => n + l.delta, 0), complete: applied >= items.length }
}

/**
 * Fold the rows' resolved lines into one line per printing.
 *
 * THE OTHER HALF OF THE 2026-09-07 RULING. The list separates every scan
 * because the reader has to be able to say "that one was the reverse holo";
 * the collection does not care which physical scan a copy came from, and ten
 * `+1` lines for one variant is ten lines of a 250-item cap
 * (`apps/api/src/routes/collection.ts` — `BATCH_MAX_ITEMS`) spent on one card.
 *
 * The API's own `foldItems` already does exactly this on the wire, so this is
 * not the thing that makes the write correct — it is what keeps a long session
 * inside the cap, and what makes the idempotency key stable: `scan-7x1,7x1` and
 * `scan-7x2` describe the identical intent, and only one of them should ever be
 * sent for it. Folding here means the key is written over the same shape the
 * server fingerprints, so "the reader scanned it twice" and "the reader stepped
 * one row to 2" are one request, not two.
 *
 * DIFFERENT PRINTINGS DO NOT FOLD. Different `variantId`, different line, which
 * is the whole thing the ruling is protecting. First-appearance order is kept
 * (the server's fold is order-defined too, and matching it costs nothing).
 */
export function foldCommitLines(lines: readonly CommitLine[]): CommitLine[] {
  const byVariant = new Map<number, CommitLine>()
  for (const line of lines) {
    const existing = byVariant.get(line.variantId)
    if (existing) existing.delta += line.delta
    else byVariant.set(line.variantId, { variantId: line.variantId, delta: line.delta })
  }
  return [...byVariant.values()]
}

/** What one row adds to its printing, counted with the rows before it (`runningOwned`). */
export interface RunningOwned {
  /** Owned before this row lands: the collection's count plus every EARLIER row of the same printing. */
  before: number
  /** ...and after it. */
  after: number
  /** This row is copy `copy` of `copies` rows of the same printing in this scan. */
  copy: number
  copies: number
}

/**
 * THE OWNED COUNT EACH ROW WILL LEAVE BEHIND, rows of one printing counted in
 * scan order.
 *
 * `FeedVariant.ownedQuantity` is the collection's count before this session, and
 * every row of a printing carries the same snapshot, so three Oricorio ex each
 * said "0 -> 1" (owner session 2026-11-26), which reads as though only one of
 * them would count. They all count (commit folds them into one +3), so the
 * second says 1 -> 2 and the third 2 -> 3.
 *
 * Derived, never stored: discard a row, change its printing or its quantity, and
 * every later row of either printing recounts. Pass the feed in SCAN order (the
 * order `feed` is kept in), whatever order the list is showing, so a row's
 * number does not change when the reader re-sorts. Rows without a printing yet
 * (`variantId` null) and rows at quantity 0 add nothing and get no entry.
 */
export function runningOwned(rows: readonly FeedEntry[]): Map<string, RunningOwned> {
  const out = new Map<string, RunningOwned>()
  const copies = new Map<number, number>()
  for (const r of rows) if (r.variantId != null && r.quantity > 0) copies.set(r.variantId, (copies.get(r.variantId) ?? 0) + 1)
  const sofar = new Map<number, { qty: number; n: number }>()
  for (const r of rows) {
    if (r.variantId == null || r.quantity <= 0) continue
    const base = r.variants.find((v) => v.variantId === r.variantId)?.ownedQuantity ?? 0
    const s = sofar.get(r.variantId) ?? { qty: 0, n: 0 }
    const before = base + s.qty
    s.qty += r.quantity
    s.n += 1
    sofar.set(r.variantId, s)
    out.set(r.id, { before, after: before + r.quantity, copy: s.n, copies: copies.get(r.variantId)! })
  }
  return out
}
