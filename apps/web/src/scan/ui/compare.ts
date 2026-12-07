// CAPTURE VS MATCH, SIDE BY SIDE (2026-12-06, owner ruling): the swipe review
// shows the reader's own rectified capture next to the catalog image it was
// named as, and in the corner of each a MAGNIFIED CALLOUT of the printed
// collector number (and set badge), "so that they can like visibly see those in
// both their capture and in the like canonical card thumbnail that was resolved
// to... see, these are the same."
//
// This file is the arithmetic behind that, kept pure so it is tested here and
// not discovered on a phone:
//
//   * WHERE the number is printed (`numberCorner`): bottom-left on every card
//     since Sun & Moon (2017), bottom-right before it (`ocr/rois.ts`'s `corner`
//     ROI exists for exactly that split). The capture's own OCR pass says which
//     when it read one (`pass: 'corner'`); otherwise the set id's series does.
//   * WHICH RECTANGLE to crop from each image (`CATALOG_NUMBER_REGION`,
//     `CAPTURE_NUMBER_REGION`). The two are different rectangles because the
//     two images are different frames: a catalog image IS the card, edge to
//     edge; a capture is the card warped into 480×670 with `rectify.ts`'s
//     CAPTURE_MARGIN of 5 % per side around it, so every card landmark sits
//     ~4.5 % closer to the centre (`cardToCapture`), plus the quad's own error.
//     The capture rectangles are therefore wider than the catalog ones mapped
//     across, and contain both that mapping and the number-line span the OCR
//     bakeoff measured on real captures (`rois.ts` header) — the tests hold them
//     to it.
//   * HOW to draw a crop at any size (`magnify`): percentages for an <img>
//     inside an overflow-hidden box, so the callout needs no canvas and no
//     second decode, and works for an object URL and a catalog URL alike.
//   * WHAT the capture's callout may say (`readCaption`): the printed key OCR
//     read, verbatim, or nothing. Never a name, never a guess — a row the
//     picture hash named has no read, and its callout is the crop alone.
//   * THE ORDER swipe review walks (`swipeOrder`): every card, in scan order.
import { CAPTURE_MARGIN } from '../engine/rectify'
import type { OcrRead } from '../ocr/pipeline'
import type { FeedEntry } from './types'

/** A rectangle in fractions of an image. `x1`/`y1` are exclusive edges. */
export interface Region {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Which bottom corner the collector number is printed in. */
export type NumberCorner = 'left' | 'right'

/**
 * The printed number's rectangle ON THE CARD — the catalog image, which is the
 * card and nothing else. Just the number line (PR #446 review: the callout has
 * to be a real enlargement of the number, not a box over the card's bottom
 * third), with a little room for the scans' few percent of drift.
 *
 *   left   Sun & Moon onward: regulation mark, set badge, `NNN/NNN`, rarity,
 *          on the last line of the bottom-left, under the illustrator.
 *   right  Before 2017 (WotC through XY): `NN/NNN` alone in the bottom-right
 *          corner, often with the set symbol near it.
 */
export const CATALOG_NUMBER_REGION: Readonly<Record<NumberCorner, Region>> = {
  left: { x0: 0.03, y0: 0.92, x1: 0.36, y1: 0.985 },
  right: { x0: 0.7, y0: 0.915, x1: 0.97, y1: 0.98 },
}

/**
 * The same printed number IN THE RECTIFIED CAPTURE (480×670, the card plus a
 * 5 % margin a side). Each is `cardToCapture` of the catalog region above,
 * widened to also hold what the detector actually found on the owner's 21
 * native captures (`ocr/rois.ts`: number line y 0.855–0.987, x from 0.033) —
 * the quad's error moves the strip by several percent, and a callout that
 * missed the number on a slightly-off quad would be worse than a slightly
 * looser one.
 */
export const CAPTURE_NUMBER_REGION: Readonly<Record<NumberCorner, Region>> = {
  left: { x0: 0.02, y0: 0.855, x1: 0.38, y1: 0.99 },
  right: { x0: 0.6, y0: 0.85, x1: 0.98, y1: 1.0 },
}

/**
 * A card-relative rectangle, in the capture's frame. The capture's quad was
 * scaled about its centre by `1 + 2 * margin` before the warp, so the card
 * spans [m, 1 - m] of the output with m = margin / (1 + 2 * margin).
 */
export function cardToCapture(r: Region, margin: number = CAPTURE_MARGIN): Region {
  const k = 1 + 2 * margin
  const m = margin / k
  const f = (v: number) => m + v / k
  return { x0: f(r.x0), y0: f(r.y0), x1: f(r.x1), y1: f(r.y1) }
}

/** Does `outer` hold all of `inner`? */
export function contains(outer: Region, inner: Region): boolean {
  return outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && outer.x1 >= inner.x1 && outer.y1 >= inner.y1
}

/**
 * The corner a set prints its number in, from the TCGdex set id's series
 * prefix (the same signal `sort.ts` reads): Sun & Moon (`sm…`), Sword & Shield
 * (`swsh…`), Scarlet & Violet (`sv…`) and Mega Evolution (`me…`) print it
 * bottom-left; every earlier series bottom-right. Null when there is no set id
 * to go on.
 */
export function numberCornerForSet(setId: string | null | undefined): NumberCorner | null {
  if (!setId) return null
  return /^(sv|swsh|sm|me)/i.test(setId) ? 'left' : 'right'
}

// ── ORIENTATION (PR #446 review) ────────────────────────────────────────────
//
// `rectify.ts` assumes a card is roughly upright: one lying sideways or upside
// down rectifies sideways or upside down (its header measures 3 of 42 owner
// captures like that), and nothing records which. A crop of the upright bottom
// corner would then magnify artwork. So the capture can be turned in quarter
// turns where its orientation is not known (no read: a read off the number
// ROIs means the card was upright). The turn is applied to the whole image,
// and the callout crops the TURNED image, so the crop follows the card.

/** Clockwise quarter turns to show a capture upright. */
export type QuarterTurns = 0 | 1 | 2 | 3

export function nextTurn(t: QuarterTurns): QuarterTurns {
  return ((t + 1) % 4) as QuarterTurns
}

/**
 * The CSS transform that shows a capture turned `turns` clockwise quarter
 * turns inside its own card-shaped box (width / height = `aspect`). A quarter
 * turn of a portrait warp is landscape, so odd turns also stretch it back: the
 * sideways card the warp squeezed into the portrait frame comes out upright at
 * card proportions. Applied right to left: scale, then rotate, about the
 * centre.
 */
export function turnTransform(turns: QuarterTurns, aspect: number): string | undefined {
  if (turns === 0) return undefined
  if (turns === 2) return 'rotate(180deg)'
  return `rotate(${turns * 90}deg) scale(${1 / aspect}, ${aspect})`
}

/**
 * Where a point of the SHOWN (turned) capture comes from in the stored one,
 * both in fractions of the image. What `turnTransform` does, as arithmetic, so
 * the tests can hold the two to each other.
 */
export function turnedToSource(u: number, v: number, turns: QuarterTurns): { x: number; y: number } {
  switch (turns) {
    case 0:
      return { x: u, y: v }
    case 1:
      return { x: v, y: 1 - u }
    case 2:
      return { x: 1 - u, y: 1 - v }
    case 3:
      return { x: 1 - v, y: u }
  }
}

/** What a row carries of its capture's OCR read (FeedEntry.read). */
export interface RowRead {
  number: string | null
  denominator: string | null
  setCode: string | null
  /** The badge as read when it was not a known code (`PL` off `PL018/094`). */
  badgeText?: string | null
  /** True when the number came off the bottom-right corner rung (a pre-2017 card). */
  corner?: boolean
}

/**
 * The part of an OCR read a row keeps once its race state is dropped: the
 * printed key and where it was found. Not the name (approximate by design, and
 * not what the callout shows), not the timings. Null when nothing printed was
 * read.
 */
export function rowRead(read: OcrRead | null | undefined): RowRead | null {
  if (!read) return null
  const badgeText = read.setCode ? null : (read.badgeText ?? null)
  if (!read.number && !read.setCode && !badgeText) return null
  return {
    number: read.number,
    denominator: read.denominator,
    setCode: read.setCode,
    ...(badgeText ? { badgeText } : {}),
    ...(read.pass === 'corner' ? { corner: true } : {}),
  }
}

/**
 * Where to look on each image. The capture follows its own read when the read
 * says (the corner rung found the number, so it IS bottom-right on this card);
 * otherwise both follow the set. A row with neither (an unnamed capture with
 * nothing read) defaults to the modern layout, which is most of what is scanned.
 */
export function numberCorners(row: { setId: string | null; read?: RowRead | null }): { capture: NumberCorner; catalog: NumberCorner } {
  const bySet = numberCornerForSet(row.setId)
  const capture: NumberCorner = row.read?.corner ? 'right' : (bySet ?? 'left')
  return { capture, catalog: bySet ?? capture }
}

/**
 * What the capture's callout says it read: the badge and the number exactly as
 * OCR produced them, or null. `SVI 086/198`, `PL 018/094`, `049`.
 */
export function readCaption(read: RowRead | null | undefined): string | null {
  if (!read) return null
  const parts: string[] = []
  const badge = read.setCode ?? read.badgeText ?? null
  if (badge) parts.push(badge)
  if (read.number && read.denominator) parts.push(`${read.number}/${read.denominator}`)
  else if (read.number) parts.push(read.number)
  return parts.length ? parts.join(' ') : null
}

/**
 * How to show `region` of an image whose width/height ratio is `imageAspect`,
 * filling a box: the box's own aspect (width / height), and the <img>'s size
 * and offset inside it as percentages of the box. `left`/`top` are negative:
 * the image is slid up and left until the region's corner is the box's.
 */
export function magnify(
  region: Region,
  imageAspect: number,
): { boxAspect: number; width: number; height: number; left: number; top: number } {
  const w = region.x1 - region.x0
  const h = region.y1 - region.y0
  if (!(w > 0) || !(h > 0) || !(imageAspect > 0)) throw new Error('magnify: empty region')
  return {
    boxAspect: (w * imageAspect) / h,
    width: 100 / w,
    height: 100 / h,
    left: (-region.x0 / w) * 100,
    top: (-region.y0 / h) * 100,
  }
}

/**
 * THE WALK (2026-12-06, owner's choice "for now"): every card, in the order it
 * was scanned — not the list's current sort, and not only the cards that need
 * attention. Hand it the FEED, which `feed.addArrival` keeps in shutter order
 * and `resolveRow` edits in place, never the reader's sorted view: equal clocks
 * keep the order they came in, and that order must not move when a card is
 * renamed (PR #446 review: a catalog-sorted view let a correction push the
 * card it named behind its twin before its printing was picked).
 */
export function swipeOrder<T extends Pick<FeedEntry, 'capturedAt'>>(entries: readonly T[]): T[] {
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.capturedAt - b.e.capturedAt || a.i - b.i)
    .map(({ e }) => e)
}

/**
 * The cards still to review, in walk order: not yet confirmed and not put off
 * ("leave it flagged") in this pass. A card the reader was just sent to
 * (`front`, e.g. "Pick printings" from the Add bar) goes first, wherever it is.
 */
export function swipeQueue<T extends Pick<FeedEntry, 'id' | 'capturedAt' | 'verified'>>(
  entries: readonly T[],
  deferred: ReadonlySet<string>,
  front: string | null = null,
): T[] {
  const walk = swipeOrder(entries).filter((e) => !e.verified && (!deferred.has(e.id) || e.id === front))
  if (!front) return walk
  const i = walk.findIndex((e) => e.id === front)
  return i <= 0 ? walk : [walk[i]!, ...walk.slice(0, i), ...walk.slice(i + 1)]
}
