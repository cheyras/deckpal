/**
 * The idle skip may only start once the canvas shows nothing (Astra, PR #445):
 * `setEntryScale(0)` changes `entryNow` alone, and the rig takes its scale in a
 * drawn frame, so one frame must still run.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DeckE } from '../DeckE'

const dormant = (DeckE.prototype as unknown as { dormant(this: object): boolean }).dormant

const settled = {
  entryNow: 0.001,
  drawnEntry: 0.001,
  entryTween: null,
  flightScale: null,
  legQueue: [],
  stationDirty: false,
}

describe('DeckE dormant guard', () => {
  it('sleeps once the zero scale has been drawn', () => {
    assert.equal(dormant.call({ ...settled }), true)
  })
  it('a scale set to nothing but not yet drawn still gets its frame', () => {
    assert.equal(dormant.call({ ...settled, drawnEntry: 1 }), false)
    assert.equal(dormant.call({ ...settled, drawnEntry: null }), false)
  })
  it('anything in motion keeps him awake', () => {
    assert.equal(dormant.call({ ...settled, entryNow: 1, drawnEntry: 1 }), false)
    assert.equal(dormant.call({ ...settled, entryTween: {} }), false)
    assert.equal(dormant.call({ ...settled, flightScale: {} }), false)
    assert.equal(dormant.call({ ...settled, legQueue: [1] }), false)
    assert.equal(dormant.call({ ...settled, stationDirty: true }), false)
  })
})
