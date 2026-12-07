// The camera fills the phone's width (2026-12-05, WI-3): one function sizes it,
// so a cap is a one-line change. Under it, since 2026-12-06, the thumbnail tray
// (SCAN_TRAY_PX) instead of the list's two-row floor; the camera crops top and
// bottom (never into the reticle) before it narrows.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { RETICLE_MARGIN_FRAC } from '../../engine/frame'
import {
  cameraBox,
  cameraSlotHeight,
  RETICLE_CLEAR_PX,
  RETICLE_SPAN_FRAC,
  SCAN_TOOLBAR_PX,
  SCAN_TRAY_PX,
  SCAN_TRAY_THUMB_PX,
} from '../coords'

/** The app header the browser fixture stands in (--app-header-h on a phone). */
const HEADER = 64

/** The Verify bar under the tray (PrimaryActionBar: 10 + 44 + 10 + its 1 px border), which Scan.tsx takes off the column first. */
const VERIFY_BAR = 65

describe('cameraSlotHeight', () => {
  it('the tray is one row of thumbnails, about 110 px', () => {
    assert.equal(SCAN_TRAY_PX, 110)
    assert.ok(SCAN_TRAY_PX >= (SCAN_TRAY_THUMB_PX * 88) / 63 + 16, 'a whole thumbnail and its badges fit')
  })
  it('a tall phone: the square is the column width', () => {
    assert.equal(cameraSlotHeight(428, 926 - HEADER), 428)
  })
  it('every phone in the plan keeps the tray under the camera', () => {
    for (const [w, h] of [[428, 781], [390, 664], [390, 844], [428, 926]] as const) {
      const col = h - HEADER - VERIFY_BAR // title row folded, Verify bar showing
      const slot = cameraSlotHeight(w, col)!
      assert.ok(col - slot - SCAN_TOOLBAR_PX >= SCAN_TRAY_PX, `${w}x${h}`)
    }
  })
  it('the camera is far bigger than under the two-row list (358 px of floor)', () => {
    const h = 664 - HEADER - VERIFY_BAR
    assert.equal(cameraSlotHeight(390, h), h - SCAN_TOOLBAR_PX - SCAN_TRAY_PX)
    assert.ok(cameraSlotHeight(390, h)! - Math.max(0, h - SCAN_TOOLBAR_PX - 358) >= 240)
  })
  it('landscape, desktop or unmeasured: null (the old flex split)', () => {
    assert.equal(cameraSlotHeight(1280, 744), null)
    assert.equal(cameraSlotHeight(0, 0), null)
  })
  it('never negative', () => assert.equal(cameraSlotHeight(100, 150), 0))
})

describe('cameraBox: crop before bars, never into the reticle', () => {
  const reticleVisible = (b: { width: number; height: number }) => b.width * RETICLE_SPAN_FRAC + 2 * RETICLE_CLEAR_PX <= b.height + 0.5
  it('the reticle spans the square less its two margins', () => assert.equal(RETICLE_SPAN_FRAC, 1 - 2 * RETICLE_MARGIN_FRAC))
  it('a square slot: the square', () => assert.deepEqual(cameraBox(428, 428, true), { width: 428, height: 428 }))
  it('a little short: full width, cropped top and bottom (390x844)', () => {
    const b = cameraBox(390, 360, true)
    assert.equal(b.width, 390)
    assert.ok(b.height < 390)
    assert.ok(reticleVisible(b))
  })
  it('every phone in the plan: full width, the whole reticle on screen', () => {
    for (const [w, h] of [[428, 781], [390, 664], [390, 844], [428, 845]] as const) {
      const b = cameraBox(w, cameraSlotHeight(w, h - HEADER - VERIFY_BAR)!, true)
      assert.equal(b.width, w, `${w}x${h}`)
      assert.ok(reticleVisible(b), `${w}x${h}`)
    }
  })
  it('too short to crop to full width: as wide as the whole reticle allows', () => {
    for (const [w, slot] of [[428, 300], [390, 240]] as const) {
      const b = cameraBox(w, slot, true)
      assert.equal(b.height, slot, `${w}/${slot}`)
      assert.ok(b.width < w && b.width > slot, `${w}/${slot}: narrower than the column, wider than a square`)
      assert.ok(reticleVisible(b), `${w}/${slot}: the whole reticle on screen`)
      assert.ok(!reticleVisible({ width: b.width + 2, height: b.height }), `${w}/${slot}: and no wider`)
    }
  })
  it('crop off (desktop, landscape): the square, as before', () => {
    assert.deepEqual(cameraBox(1280, 361, false), { width: 361, height: 361 })
    assert.deepEqual(cameraBox(390, 300, false), { width: 300, height: 300 })
  })
  it('a slot taller than wide stays a square of the width', () => assert.deepEqual(cameraBox(390, 500, true), { width: 390, height: 390 }))
})
