// The camera fills the phone's width (2026-12-05, WI-3): one function sizes it,
// so a cap is a one-line change. The follow-up the same day: the list ALWAYS
// keeps two whole rows, and the camera crops top and bottom (never into the
// reticle) before it narrows.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { RETICLE_MARGIN_FRAC } from '../../engine/frame'
import {
  cameraBox,
  cameraSlotHeight,
  RETICLE_CLEAR_PX,
  RETICLE_SPAN_FRAC,
  SCAN_LIST_FLOOR_PX,
  SCAN_LIST_HEADER_PX,
  SCAN_LIST_ROW_GAP_PX,
  SCAN_LIST_ROW_PX,
  SCAN_TOOLBAR_PX,
} from '../coords'

/** The app header the browser fixture stands in (--app-header-h on a phone). */
const HEADER = 64

describe('cameraSlotHeight', () => {
  it('the list floor is its header and two whole rows', () => {
    assert.equal(SCAN_LIST_FLOOR_PX, SCAN_LIST_HEADER_PX + 2 * SCAN_LIST_ROW_PX + SCAN_LIST_ROW_GAP_PX)
    assert.ok(SCAN_LIST_ROW_PX >= 148, 'a row with its printing control measured 148 px')
  })
  it('a tall phone: the square is the column width', () => {
    assert.equal(cameraSlotHeight(428, 926 - HEADER), 428)
  })
  it('every phone in the plan keeps two rows under the camera', () => {
    for (const [w, h] of [[428, 781], [390, 664], [390, 844], [428, 926]] as const) {
      const col = h - HEADER // title row folded
      const slot = cameraSlotHeight(w, col)!
      assert.ok(col - slot - SCAN_TOOLBAR_PX >= SCAN_LIST_FLOOR_PX, `${w}x${h}`)
    }
  })
  it('a short phone: the list keeps its floor and the camera gives way', () => {
    const h = 664 - HEADER
    assert.equal(cameraSlotHeight(390, h), h - SCAN_TOOLBAR_PX - SCAN_LIST_FLOOR_PX)
    assert.ok(cameraSlotHeight(390, h)! < 390)
  })
  it('landscape, desktop or unmeasured: null (the old flex split)', () => {
    assert.equal(cameraSlotHeight(1280, 744), null)
    assert.equal(cameraSlotHeight(0, 0), null)
  })
  it('never negative', () => assert.equal(cameraSlotHeight(300, 320), 0))
})

describe('cameraBox: crop before bars, never into the reticle', () => {
  const reticleVisible = (b: { width: number; height: number }) => b.width * RETICLE_SPAN_FRAC + 2 * RETICLE_CLEAR_PX <= b.height + 0.5
  it('the reticle spans the square less its two margins', () => assert.equal(RETICLE_SPAN_FRAC, 1 - 2 * RETICLE_MARGIN_FRAC))
  it('a square slot: the square', () => assert.deepEqual(cameraBox(428, 428, true), { width: 428, height: 428 }))
  it('a little short: full width, cropped top and bottom (390x844)', () => {
    const b = cameraBox(390, cameraSlotHeight(390, 844 - HEADER)!, true)
    assert.equal(b.width, 390)
    assert.ok(b.height < 390)
    assert.ok(reticleVisible(b))
  })
  it('too short to crop to full width: as wide as the whole reticle allows (428x781, 390x664)', () => {
    for (const [w, h] of [[428, 781], [390, 664]] as const) {
      const slot = cameraSlotHeight(w, h - HEADER)!
      const b = cameraBox(w, slot, true)
      assert.equal(b.height, slot, `${w}x${h}`)
      assert.ok(b.width < w && b.width > slot, `${w}x${h}: narrower than the column, wider than a square`)
      assert.ok(reticleVisible(b), `${w}x${h}: the whole reticle on screen`)
      assert.ok(!reticleVisible({ width: b.width + 2, height: b.height }), `${w}x${h}: and no wider`)
    }
  })
  it('crop off (desktop, landscape): the square, as before', () => {
    assert.deepEqual(cameraBox(1280, 361, false), { width: 361, height: 361 })
    assert.deepEqual(cameraBox(390, 300, false), { width: 300, height: 300 })
  })
  it('a slot taller than wide stays a square of the width', () => assert.deepEqual(cameraBox(390, 500, true), { width: 390, height: 390 }))
})
