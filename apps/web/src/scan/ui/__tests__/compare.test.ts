// Run: node --import tsx --test src/scan/ui/__tests__/compare.test.ts
//
// Swipe review's capture-vs-match comparison (compare.ts, 2026-12-06): where
// the printed number is on each image, how a crop of it is drawn, what the
// capture's callout may say, and the order the cards are walked in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CAPTURE_NUMBER_REGION,
  CATALOG_NUMBER_REGION,
  cardToCapture,
  contains,
  magnify,
  numberCornerForSet,
  numberCorners,
  readCaption,
  rowRead,
  swipeOrder,
  swipeQueue,
  type Region,
} from '../compare'
import { ROIS } from '../../ocr/rois'
import { CAPTURE_MARGIN } from '../../engine/rectify'
import type { OcrRead } from '../../ocr/pipeline'

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`)

test('cardToCapture: the card spans the middle of the capture, CAPTURE_MARGIN a side', () => {
  const whole = cardToCapture({ x0: 0, y0: 0, x1: 1, y1: 1 })
  const m = CAPTURE_MARGIN / (1 + 2 * CAPTURE_MARGIN)
  near(whole.x0, m)
  near(whole.y0, m)
  near(whole.x1, 1 - m)
  near(whole.y1, 1 - m)
  // ~4.5 % at the shipped 5 % margin, as ocr/rois.ts states.
  near(whole.x0, 0.0454545, 1e-6)
  // The centre does not move.
  const c = cardToCapture({ x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.5 })
  near(c.x0, 0.5)
  near(c.y1, 0.5)
  // No margin, no change.
  assert.deepEqual(cardToCapture({ x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 }, 0), { x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 })
})

test('the capture regions hold the catalog regions mapped into the capture frame', () => {
  for (const corner of ['left', 'right'] as const) {
    const mapped = cardToCapture(CATALOG_NUMBER_REGION[corner])
    assert.ok(contains(CAPTURE_NUMBER_REGION[corner], mapped), `${corner}: ${JSON.stringify(mapped)}`)
  }
})

test('the capture regions hold what the OCR bakeoff measured on real captures', () => {
  // rois.ts header: number line y0 0.855..0.957, y1 0.894..0.987, x0 0.033..0.179.
  const measured: Region = { x0: 0.033, y0: 0.855, x1: 0.3, y1: 0.987 }
  assert.ok(contains(CAPTURE_NUMBER_REGION.left, measured))
  // The pre-2017 corner the OCR's corner rung reads is inside the right one.
  assert.ok(contains(CAPTURE_NUMBER_REGION.right, ROIS.corner))
})

test('every region is a real rectangle inside its image', () => {
  for (const r of [...Object.values(CATALOG_NUMBER_REGION), ...Object.values(CAPTURE_NUMBER_REGION)]) {
    assert.ok(r.x0 >= 0 && r.y0 >= 0 && r.x1 <= 1 && r.y1 <= 1, JSON.stringify(r))
    assert.ok(r.x1 > r.x0 && r.y1 > r.y0, JSON.stringify(r))
    // Bottom of the card, where numbers are printed.
    assert.ok(r.y0 > 0.8, JSON.stringify(r))
  }
})

test('magnify: the region fills the box exactly', () => {
  const r: Region = { x0: 0.2, y0: 0.8, x1: 0.6, y1: 1.0 }
  const m = magnify(r, 0.75)
  // Box aspect = region width in px / region height in px, for an image 0.75 wide per 1 tall.
  near(m.boxAspect, (0.4 * 0.75) / 0.2)
  near(m.width, 250)
  near(m.height, 500)
  // The image's left edge sits so the region's left edge is the box's: -0.2/0.4 of the box.
  near(m.left, -50)
  near(m.top, -400)
  // Its right edge then lands at left + width = 200 % = 1 / 0.4 * (1 - 0.2)... i.e. x1 maps to 100 %.
  near(m.left + (m.width * r.x1), 100)
  near(m.top + (m.height * r.y1), 100)
  assert.throws(() => magnify({ x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.9 }, 1))
})

test('magnify: the whole image is the identity', () => {
  const m = magnify({ x0: 0, y0: 0, x1: 1, y1: 1 }, 0.716)
  near(m.width, 100)
  near(m.height, 100)
  near(m.left, 0)
  near(m.top, 0)
  near(m.boxAspect, 0.716)
})

test('numberCornerForSet: modern series print bottom-left, older ones bottom-right', () => {
  for (const id of ['sv1', 'sv3pt5', 'svp', 'swsh12', 'swsh12pt5', 'sm1', 'sm115', 'me01', 'mee']) assert.equal(numberCornerForSet(id), 'left', id)
  for (const id of ['base1', 'xy1', 'bw1', 'dp1', 'ex1', 'hgss1', 'pl1', 'neo1', 'gym1', 'ecard1']) assert.equal(numberCornerForSet(id), 'right', id)
  assert.equal(numberCornerForSet(null), null)
  assert.equal(numberCornerForSet(''), null)
})

test('numberCorners: the capture follows its own read, else the set; no set, modern', () => {
  assert.deepEqual(numberCorners({ setId: 'sv1', read: null }), { capture: 'left', catalog: 'left' })
  assert.deepEqual(numberCorners({ setId: 'base1' }), { capture: 'right', catalog: 'right' })
  // The corner rung found the number: it IS bottom-right on this capture.
  assert.deepEqual(numberCorners({ setId: null, read: { number: '58', denominator: '102', setCode: null, corner: true } }), { capture: 'right', catalog: 'right' })
  // Unnamed, nothing read: the modern layout.
  assert.deepEqual(numberCorners({ setId: null, read: null }), { capture: 'left', catalog: 'left' })
})

const ocr = (over: Partial<OcrRead>): OcrRead => ({ name: null, number: null, denominator: null, setCode: null, ms: 0, pass: 'roi', ...over })

test('rowRead keeps the printed key and where it was found, never the name', () => {
  assert.equal(rowRead(null), null)
  assert.equal(rowRead(ocr({ name: 'Pikachu' })), null)
  assert.deepEqual(rowRead(ocr({ name: 'Pikachu', number: '086', denominator: '198', setCode: 'SVI' })), { number: '086', denominator: '198', setCode: 'SVI' })
  assert.deepEqual(rowRead(ocr({ number: '58', denominator: '102', pass: 'corner' })), { number: '58', denominator: '102', setCode: null, corner: true })
  assert.deepEqual(rowRead(ocr({ number: '018', denominator: '094', badgeText: 'PL' })), { number: '018', denominator: '094', setCode: null, badgeText: 'PL' })
})

test('readCaption quotes the read and invents nothing', () => {
  assert.equal(readCaption(null), null)
  assert.equal(readCaption(undefined), null)
  assert.equal(readCaption({ number: null, denominator: null, setCode: null }), null)
  assert.equal(readCaption({ number: '086', denominator: '198', setCode: 'SVI' }), 'SVI 086/198')
  assert.equal(readCaption({ number: '049', denominator: null, setCode: null }), '049')
  assert.equal(readCaption({ number: '018', denominator: '094', setCode: null, badgeText: 'PL' }), 'PL 018/094')
  assert.equal(readCaption({ number: null, denominator: null, setCode: 'MEE' }), 'MEE')
})

const row = (id: string, capturedAt: number, verified = false) => ({ id, capturedAt, verified })

test('swipeOrder walks every card in scan order, whatever order it was handed', () => {
  const rows = [row('c', 30), row('a', 10), row('b', 20), row('a2', 10)]
  assert.deepEqual(swipeOrder(rows).map((r) => r.id), ['a', 'a2', 'b', 'c'])
  // Stable on equal clocks; does not mutate the input.
  assert.deepEqual(rows.map((r) => r.id), ['c', 'a', 'b', 'a2'])
})

test('swipeQueue: unconfirmed, not put off, in scan order; a requested card first', () => {
  const rows = [row('d', 40), row('b', 20, true), row('a', 10), row('c', 30)]
  assert.deepEqual(swipeQueue(rows, new Set()).map((r) => r.id), ['a', 'c', 'd'])
  assert.deepEqual(swipeQueue(rows, new Set(['a'])).map((r) => r.id), ['c', 'd'])
  assert.deepEqual(swipeQueue(rows, new Set(), 'd').map((r) => r.id), ['d', 'a', 'c'])
  // A card put off comes back when it is asked for.
  assert.deepEqual(swipeQueue(rows, new Set(['d']), 'd').map((r) => r.id), ['d', 'a', 'c'])
  // A request for a confirmed or missing card changes nothing.
  assert.deepEqual(swipeQueue(rows, new Set(), 'b').map((r) => r.id), ['a', 'c', 'd'])
  assert.deepEqual(swipeQueue(rows, new Set(), 'zz').map((r) => r.id), ['a', 'c', 'd'])
})
