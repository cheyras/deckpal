// The camera fills the phone's width (2026-12-05, WI-3): one function sizes it,
// so a cap is a one-line change.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { cameraSlotHeight, SCAN_LIST_FLOOR_PX, SCAN_TOOLBAR_PX } from '../coords'

describe('cameraSlotHeight', () => {
  it('a tall phone: the square is the column width', () => {
    // 390×844 minus the 56 px app header, title row folded.
    assert.equal(cameraSlotHeight(390, 788), 390)
    assert.equal(cameraSlotHeight(428, 870), 428)
  })
  it('a short phone: the list keeps its floor and the camera gives way', () => {
    const h = 600 - 56
    assert.equal(cameraSlotHeight(390, h), h - SCAN_TOOLBAR_PX - SCAN_LIST_FLOOR_PX)
    assert.ok(cameraSlotHeight(390, h)! < 390)
  })
  it('landscape, desktop or unmeasured: null (the old flex split)', () => {
    assert.equal(cameraSlotHeight(1280, 744), null)
    assert.equal(cameraSlotHeight(0, 0), null)
  })
  it('never negative', () => assert.equal(cameraSlotHeight(300, 320), 116))
})
