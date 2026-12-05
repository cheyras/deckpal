// The missed-flip watch (missedFlip.ts) driven by the shipping decision: the
// presentation machine, the auto-capture gates (decideAutoCapture, the size
// gate) and real looks (lookScenes.ts), tick by tick, as Scan.tsx drives it.
// WI-10 of the 2026-12-05 round: the record fires on a card that was locked and
// never taken; the notice fires only while flipping; a normal flip, a card held
// still and a card set down and picked up alone say nothing.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Quad } from '../../engine/contract'
import type { CardLook } from '../../engine/look'
import { createCardBackHolds, decideAutoCapture } from '../autoCapture'
import { createMissWatch, MISS_CONTEXT_LOCK_MS, MISS_LEAVE_TICKS, MISS_LOCK_TICKS, MISS_NOTICE_MIN_LOCK_TICKS, type EpisodeMiss } from '../missedFlip'
import { createPresentation } from '../presentation'
import { CARD_QUAD, lookOf, N } from './lookScenes'

const TICK_MS = 125
const BUSY_MS = 500
const HAND = lookOf(50)
const TABLE = lookOf(60)
const looks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((s) => lookOf(s))

/** The card quad shrunk about its centre: the size gate holds it ("Move a little closer"). */
function far(q: Quad, k = 0.5): Quad {
  const cx = q.reduce((a, p) => a + p[0], 0) / 4
  const cy = q.reduce((a, p) => a + p[1], 0) / 4
  return q.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]) as Quad
}

/** Scan.tsx's auto-capture effect, minus React: decide, feed the watch, fire. */
function rig(busyMs = BUSY_MS) {
  const presentation = createPresentation()
  const cardBacks = createCardBackHolds()
  const watch = createMissWatch()
  let now = 0
  let seq = 0
  let busyUntil = -Infinity
  const misses: Array<{ at: number; miss: EpisodeMiss }> = []
  const notices: number[] = []
  let fires = 0
  /** One detect tick. `lock: false` is nothing locked; `spot` is what lies on the watched spot. */
  const tick = (o: { lock?: number | false; look?: CardLook | null; quad?: Quad; spot?: CardLook | null } = {}) => {
    now += TICK_MS
    const lock = o.lock === false || o.lock === undefined ? null : { id: o.lock, quad: o.quad ?? CARD_QUAD }
    const look = lock ? (o.look ?? null) : null
    const busy = now < busyUntil
    const v = decideAutoCapture(lock, look, {
      presentation,
      spotLook: presentation.watchQuad() ? (o.spot ?? null) : null,
      now,
      busy,
      cardBacks,
      size: { frameSide: N },
    })
    const fired = !!lock && v.fire && !!v.kind
    const step = watch.observe({
      now,
      lockId: lock?.id ?? null,
      look,
      state: v.presentation.state,
      candidate: v.kind,
      fired,
      busy,
      tooFar: v.tooFar,
      focusWait: v.focusWait,
      cardBack: v.cardBack,
    })
    if (step.miss) misses.push({ at: now, miss: step.miss })
    if (step.notice) notices.push(now)
    if (fired) {
      presentation.fire({ kind: v.kind!, now, captureId: `cap-${++seq}`, trackId: lock!.id, quad: lock!.quad, look })
      busyUntil = now + busyMs
      fires++
    }
    return { v, step, fired }
  }
  /** Hold a card on the spot for n ticks. */
  const hold = (id: number, look: CardLook, n: number, quad?: Quad) => {
    for (let i = 0; i < n; i++) tick({ lock: id, look, quad, spot: look })
  }
  /** A hand over the spot for n ticks (nothing locked). */
  const cover = (n: number) => {
    for (let i = 0; i < n; i++) tick({ lock: false, spot: HAND })
  }
  const empty = (n: number) => {
    for (let i = 0; i < n; i++) tick({ lock: false, spot: TABLE })
  }
  return { tick, hold, cover, empty, misses, notices, get fires() { return fires }, get now() { return now } }
}

describe('missed flip — the record', () => {
  it('a card locked and held by the size gate until it leaves is an episode-miss, and the pill says so while flipping', () => {
    const r = rig()
    r.hold(1, looks[0]!, 8)
    assert.equal(r.fires, 1, 'precondition: the first card is taken')
    r.cover(3)
    // The next card, shown too far away for 5 ticks (625 ms), then gone.
    r.hold(2, looks[1]!, 5, far(CARD_QUAD))
    assert.equal(r.fires, 1, 'precondition: the size gate held it')
    r.empty(MISS_LEAVE_TICKS)
    assert.equal(r.misses.length, 1)
    const m = r.misses[0]!.miss
    assert.equal(m.lockTicks, 5)
    assert.deepEqual(m.gates, { size: 5, focus: 0, busy: 0, unsteady: 0 })
    assert.equal(m.runMs, 4 * TICK_MS)
    assert.ok(m.msSincePrevCapture !== null && m.msSincePrevCapture > 0 && m.msSincePrevCapture < 3_000)
    assert.deepEqual(r.notices, [r.misses[0]!.at], 'a capture 1.5 s before: flipping, said at once')
  })

  it('a lock shorter than MISS_LOCK_TICKS is a glimpse, not a miss', () => {
    const r = rig()
    r.hold(1, looks[0]!, 8)
    r.cover(3)
    r.hold(2, looks[1]!, MISS_LOCK_TICKS - 1, far(CARD_QUAD))
    r.empty(10)
    assert.equal(r.misses.length, 0)
    assert.equal(r.notices.length, 0)
  })

  it('a run between MISS_LOCK_TICKS and MISS_NOTICE_MIN_LOCK_TICKS is recorded, not said', () => {
    const r = rig()
    r.hold(1, looks[0]!, 8)
    r.cover(3)
    r.hold(2, looks[1]!, MISS_NOTICE_MIN_LOCK_TICKS - 1, far(CARD_QUAD))
    r.empty(MISS_LEAVE_TICKS)
    assert.equal(r.misses.length, 1)
    assert.equal(r.misses[0]!.miss.lockTicks, MISS_NOTICE_MIN_LOCK_TICKS - 1)
    assert.equal(r.notices.length, 0)
    r.empty(20)
    assert.equal(r.notices.length, 0)
  })

  it('a card that is taken after being held is not a miss: the capture ends the run', () => {
    const r = rig()
    r.hold(1, looks[0]!, 8)
    r.cover(3)
    r.hold(2, looks[1]!, 6, far(CARD_QUAD)) // held for size...
    r.hold(2, looks[1]!, 6) // ...then brought closer, and taken
    assert.equal(r.fires, 2)
    r.cover(3)
    r.empty(10)
    assert.equal(r.misses.length, 0)
  })
})

describe('missed flip — no notice on normal use', () => {
  it('a stack flipped at one card a second, every card taken: no record, no notice', () => {
    const r = rig()
    for (let i = 0; i < 12; i++) {
      // The card arrives and holds for 5 ticks; the hand slides it off (the
      // card, still locked, leaving on its own track), and the next comes.
      r.hold(i + 1, looks[i]!, 5)
      r.tick({ lock: i + 1, look: looks[i]!, spot: HAND })
      r.cover(2)
    }
    assert.equal(r.fires, 12, 'precondition: every card taken')
    assert.equal(r.misses.length, 0, JSON.stringify(r.misses))
    assert.equal(r.notices.length, 0)
  })

  it('the card just taken, lifted away on a NEW track id and shrinking (size-held), is its departure, not a miss', () => {
    // The first replay's false notices: the tracker re-identifies the card as
    // it is lifted, and the size gate holds it as it shrinks away.
    const r = rig()
    r.hold(1, looks[0]!, 8)
    r.cover(2)
    for (const k of [0.9, 0.8, 0.7, 0.6, 0.5]) r.tick({ lock: 7, look: looks[0]!, quad: far(CARD_QUAD, k), spot: HAND })
    r.empty(10)
    assert.equal(r.misses.length, 0, JSON.stringify(r.misses))
    assert.equal(r.notices.length, 0)
  })

  it('one card held still for a minute: no record, no notice', () => {
    const r = rig()
    r.hold(1, looks[0]!, 480)
    assert.equal(r.fires, 1)
    assert.equal(r.misses.length, 0)
    assert.equal(r.notices.length, 0)
  })

  it('a card set down out of the size gate’s reach and picked up, alone: recorded, never said', () => {
    const r = rig()
    r.empty(20)
    r.hold(1, looks[0]!, 12, far(CARD_QUAD))
    r.empty(30)
    assert.equal(r.fires, 0)
    assert.equal(r.misses.length, 1, 'the trace still says the policy held it')
    assert.equal(r.notices.length, 0, 'no capture before it and no card after it: not flipping')
  })
})

describe('missed flip — the flipping context', () => {
  it('no capture before, but a new card locks within 1.5 s: said on that lock', () => {
    const r = rig()
    r.hold(1, looks[0]!, 6, far(CARD_QUAD))
    r.empty(MISS_LEAVE_TICKS)
    assert.equal(r.misses.length, 1)
    assert.equal(r.notices.length, 0, 'not yet: nothing says the reader is flipping')
    r.empty(2)
    r.hold(2, looks[1]!, 1)
    assert.equal(r.notices.length, 1, 'the next card arrived: flipping')
  })

  it('a new card after the 1.5 s window says nothing, and a notice is said once', () => {
    const r = rig()
    r.hold(1, looks[0]!, 6, far(CARD_QUAD))
    r.empty(MISS_LEAVE_TICKS + Math.ceil(MISS_CONTEXT_LOCK_MS / TICK_MS) + 1)
    r.hold(2, looks[1]!, 8)
    r.cover(3)
    r.hold(3, looks[2]!, 8)
    assert.equal(r.notices.length, 0)
  })

  it('a card held off by a slow capture pipeline (busy) until it leaves: recorded as busy', () => {
    const r = rig(3_000)
    r.hold(1, looks[0]!, 4)
    assert.equal(r.fires, 1)
    r.cover(2)
    r.hold(2, looks[1]!, 5)
    assert.equal(r.fires, 1, 'precondition: the pipeline was still busy')
    r.empty(MISS_LEAVE_TICKS)
    assert.equal(r.misses.length, 1)
    assert.deepEqual(r.misses[0]!.miss.gates, { size: 0, focus: 0, busy: 5, unsteady: 0 })
    assert.equal(r.notices.length, 1)
  })
})
