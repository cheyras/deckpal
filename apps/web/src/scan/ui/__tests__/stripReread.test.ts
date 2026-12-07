// Run: node --import tsx --test src/scan/ui/__tests__/stripReread.test.ts
//
// THE STRIP RE-READ'S BOOKKEEPING (stripReread.ts): which frames are grabbed,
// that a read with its pair pays nothing, that only the episode's own card on
// its own lock is grabbed, that the reads stop once the vote is settled, and
// that the deadline holds.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { OcrRead } from '../../ocr/pipeline'
import type { StripFields } from '../../ocr/stripVote'
import {
  createRereadPlan,
  createStripRereads,
  pickRereadFrames,
  REREAD_DEFAULTS,
  voteSettled,
  type RereadTick,
} from '../stripReread'

const read = (over: Partial<OcrRead> = {}): OcrRead => ({ name: 'Energy Retrieval', number: null, denominator: null, setCode: null, pass: 'roi', ms: 900, ...over })
const pair = (number: string, denominator: string, setCode: string | null = null): StripFields => ({ number, denominator, setCode })
const NONE: StripFields = { number: null, denominator: null, setCode: null }

describe('the frame plan', () => {
  it('spaces grabs by minGapMs from the shutter and stops at maxFrames and the window', () => {
    const t = { ...REREAD_DEFAULTS, maxFrames: 3, minGapMs: 250, windowMs: 2000 }
    const frames = [100, 125, 250, 375, 500, 625, 750, 2500].map((dtMs) => ({ dtMs, sharpness: 400 }))
    assert.deepEqual(
      pickRereadFrames(frames, t).map((f) => f.dtMs),
      [250, 500, 750],
    )
    assert.deepEqual(
      pickRereadFrames(frames, { ...t, maxFrames: 9 }).map((f) => f.dtMs),
      [250, 500, 750],
      'nothing after the window',
    )
  })

  it('a sharpness floor refuses a measured blur and never a missing measurement', () => {
    const plan = createRereadPlan({ ...REREAD_DEFAULTS, minSharpness: 300 })
    assert.equal(plan.offer({ dtMs: 300, sharpness: 120 }), false)
    assert.equal(plan.offer({ dtMs: 400, sharpness: null }), true)
    assert.equal(plan.offer({ dtMs: 700, sharpness: 500 }), true)
  })
})

describe('voteSettled', () => {
  it('stops once a pair leads by more than the frames left', () => {
    assert.equal(voteSettled([pair('082', '086'), pair('082', '086')], 1), true)
    assert.equal(voteSettled([pair('082', '086'), pair('082', '086')], 2), false)
  })
  it('stops when no pair can reach agreement any more', () => {
    assert.equal(voteSettled([NONE, NONE, NONE], 0), true)
    assert.equal(voteSettled([NONE, NONE], 1), true, 'one frame left cannot make two votes')
    assert.equal(voteSettled([NONE, pair('082', '086')], 1), false)
    assert.equal(voteSettled([NONE, NONE, NONE], 1), true)
  })
})

function harness(reads: (StripFields | null)[]) {
  const grabbed: number[] = []
  const readCalls: number[] = []
  let n = 0
  const r = createStripRereads({
    grab: async (trackId) => {
      grabbed.push(trackId)
      return new Blob([String(n++)])
    },
    read: async (blob) => {
      const i = Number(await blob.text())
      readCalls.push(i)
      return reads[i] ?? null
    },
  })
  const tick = (over: Partial<RereadTick>): void =>
    r.tick({ now: 0, episodeCaptureId: 'cap-1', watching: true, lockedTrackId: 7, sharpness: 500, ...over })
  return { r, grabbed, readCalls, tick }
}

describe('createStripRereads', () => {
  it('grabs only the episode card, on its own lock, while WATCHING', () => {
    const h = harness([])
    h.r.open('cap-1', 7, 0)
    h.tick({ now: 300, lockedTrackId: 8 }) // another track
    h.tick({ now: 400, episodeCaptureId: 'cap-0' }) // not this episode... closes it
    h.tick({ now: 700 })
    assert.deepEqual(h.grabbed, [], 'a tick for another episode closed the session')

    const g = harness([])
    g.r.open('cap-1', 7, 0)
    g.tick({ now: 300 })
    g.tick({ now: 400 }) // too soon after the last grab
    g.tick({ now: 600 })
    g.tick({ now: 900, watching: false }) // the card was disturbed: closed
    g.tick({ now: 1200 })
    assert.deepEqual(g.grabbed, [7, 7])
  })

  it('a capture read with its pair stops as soon as two frames back it (no override is possible)', async () => {
    const h = harness([pair('082', '086'), pair('082', '086'), pair('083', '086'), pair('083', '086')])
    h.r.open('cap-1', 7, 0)
    h.tick({ now: 300 })
    h.tick({ now: 600 })
    const own = read({ number: '082', denominator: '086', setCode: 'WHT' })
    // Still open (two more frames could come): capture + 2 = 3 votes, and the
    // two frames left could reach 2 at most.
    const out = await h.r.settle('cap-1', own, () => 900)
    assert.equal(out?.number, '082')
    assert.equal(out?.setCode, 'WHT')
    assert.equal((out as { overridden?: unknown }).overridden, undefined)
    assert.deepEqual(h.readCalls, [0, 1])
    assert.equal(h.r.pending, 0)
  })

  it('proposes an override when two frames outvote the capture pair, keeping the capture read', async () => {
    const h = harness([pair('083', '086'), pair('083', '086')])
    h.r.open('cap-1', 7, 0)
    h.tick({ now: 300 })
    h.tick({ now: 600 })
    h.tick({ now: 3000 }) // past the window: closed
    const own = read({ number: '082', denominator: '086', setCode: 'WHT' })
    const out = await h.r.settle('cap-1', own, () => 3000)
    assert.equal(out?.number, '083')
    assert.equal(out?.overridden, own)
    assert.equal(out?.stripVote?.overrode, true)
    assert.deepEqual(h.readCalls, [0, 1])
  })

  it('a stalled camera ends the wait at the window, not never', async () => {
    const r = createStripRereads(
      { grab: async () => new Blob(['0']), read: async () => pair('082', '086') },
      { ...REREAD_DEFAULTS, windowMs: 300 },
    )
    r.open('cap-1', 7, 0)
    r.tick({ now: 250, episodeCaptureId: 'cap-1', watching: true, lockedTrackId: 7, sharpness: 500 })
    // One frame, then no more ticks; the frozen clock never passes the window.
    const out = await r.settle('cap-1', read(), () => 0)
    assert.equal(out?.number, null, 'one frame alone is never believed')
  })

  it('fills the agreed pair in, and stops reading once the vote is settled', async () => {
    const h = harness([pair('082', '086', 'WHT'), pair('082', '086', 'WHT'), NONE, NONE])
    h.r.open('cap-1', 7, 0)
    for (const now of [300, 600, 900, 1200]) h.tick({ now })
    h.tick({ now: 3000 }) // past the window: closed
    assert.equal(h.grabbed.length, 4)
    const out = await h.r.settle('cap-1', read(), () => 3000)
    assert.equal(out?.number, '082')
    assert.equal(out?.setCode, 'WHT')
    assert.equal(out?.name, 'Energy Retrieval')
    // Two agreeing frames lead by 2 with 2 left: the third is read, then 2 > 1.
    assert.deepEqual(h.readCalls, [0, 1, 2])
  })

  it('one frame alone does not answer', async () => {
    const h = harness([pair('082', '086', 'WHT'), NONE])
    h.r.open('cap-1', 7, 0)
    h.tick({ now: 300 })
    h.tick({ now: 600 })
    h.tick({ now: 3000 })
    const out = await h.r.settle('cap-1', read(), () => 3000)
    assert.equal(out?.number, null)
    assert.equal(out?.stripVote?.used, false)
  })

  it('past the deadline the vote is taken over nothing, and the read is unchanged in fields', async () => {
    const h = harness([pair('082', '086'), pair('082', '086')])
    h.r.open('cap-1', 7, 0)
    h.tick({ now: 300 })
    h.tick({ now: 600 })
    h.tick({ now: 3000 })
    const out = await h.r.settle('cap-1', read(), () => REREAD_DEFAULTS.deadlineMs + 1)
    assert.equal(out?.number, null)
    assert.deepEqual(h.readCalls, [])
  })

  it('a capture that waited in the processing queue is read: its deadline runs from its start', async () => {
    const h = harness([pair('083', '086'), pair('083', '086')])
    h.r.open('cap-1', 7, 0)
    h.tick({ now: 300 })
    h.tick({ now: 600 })
    h.tick({ now: 3000 })
    // Shutter at 0, processing started at 9 s (two captures ahead of it).
    const startedAt = 9_000
    const own = read({ number: '082', denominator: '086', setCode: 'WHT' })
    const out = await h.r.settle('cap-1', own, () => startedAt + 100, startedAt)
    assert.equal(out?.number, '083', 'the frames were read, not dropped as late')
    assert.deepEqual(h.readCalls, [0, 1])
  })

  it('a capture never opened (OCR off) settles to its own read; drop forgets one', async () => {
    const h = harness([])
    const own = read()
    assert.equal(await h.r.settle('cap-9', own, () => 0), own)
    h.r.open('cap-2', 7, 0)
    assert.equal(h.r.pending, 1)
    h.r.drop('cap-2')
    assert.equal(h.r.pending, 0)
  })

  it('a grab that throws is a frame that read nothing', async () => {
    const r = createStripRereads({
      grab: async () => {
        throw new Error('scan engine: no track 7')
      },
      read: async () => pair('082', '086'),
    })
    r.open('cap-1', 7, 0)
    r.tick({ now: 300, episodeCaptureId: 'cap-1', watching: true, lockedTrackId: 7, sharpness: null })
    r.tick({ now: 600, episodeCaptureId: 'cap-1', watching: true, lockedTrackId: 7, sharpness: null })
    r.tick({ now: 3000, episodeCaptureId: 'cap-1', watching: true, lockedTrackId: 7, sharpness: null })
    const out = await r.settle('cap-1', read(), () => 3000)
    assert.equal(out?.number, null)
  })
})
