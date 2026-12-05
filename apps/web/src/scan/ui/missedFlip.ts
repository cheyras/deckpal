// THE MISSED FLIP — a card the policy was free to take, held for a moment, and
// gone without a capture (field session 2026-12-05, F25 and F14).
//
// The owner flipped a stack of Delta Reign cards "really fast" on purpose, and
// Nidorina never reached the list: no row, no needs-input entry, no discard. He
// found it at Verify, by counting. Why it was missed is still unknown (the
// session's tick trace sits behind the owner-only scan-flags endpoint and was
// not read), so this module does the two things that do not depend on the
// cause:
//
//   1. It RECORDS each such miss as an `episode-miss` trace event (flags.ts),
//      with which gate held each of its lock ticks, so the next session's trace
//      says why without a second field test.
//   2. It decides when the reader should be TOLD, at the moment: "Missed one —
//      hold it a moment" costs one re-flip; a silent miss found at Verify costs
//      a recount of the stack.
//
// ── WHAT COUNTS AS A MISS ───────────────────────────────────────────────────
//
// An UNCOVERED lock tick is a lock while the presentation machine is not
// WATCHING (presentation.ts): IDLE or BROKEN, the two states in which a lock is
// a card the policy is there to take. A lock while WATCHING is the episode's
// card, already taken, and is never a miss here. A card back is not a card.
//
// A miss is a run of at least MISS_LOCK_TICKS uncovered lock ticks (about 375 ms
// at the device's ~8 Hz) that ends with MISS_LEAVE_TICKS ticks in a row with no
// uncovered lock — the card left — and no capture fired during it. A capture
// (automatic or the reader's press) ends the run as taken.
//
// ONE EXCLUSION, measured on the stack-flip videos: after a break, the card
// JUST TAKEN is usually still locked for a few ticks while the hand lifts it
// away. Those ticks are its departure, not a new card, and are not counted:
//   - a lock whose look is within QUIET_MAX of the last capture's look (the
//     presentation machine's own "this is the episode's card" band), whatever
//     its track — the tracker often re-identifies a card as it is lifted, and
//     the size gate then holds it as it shrinks away; on the first replay
//     (track rule only) those were most of the false notices;
//   - a lock on the track the capture was taken on that the machine does not
//     offer (unsteady after the break). If it settles, it counts like any other.
// They are counted apart (`departTicks`), so the trace shows how often.
//
// The cost of that exclusion, stated: a new card that looks like the last one
// (two energies of one type; White Flare cards of one type sit 0.44-0.99 apart,
// PR #416) can be taken for the last card leaving, and its miss is not said.
// A swap the machine never saw as a break (it stays WATCHING) is out of reach
// too: it cannot be told from the card simply staying, by this or any other
// tick-level signal. Both are what this record's coverage measures.
//
// ── WHEN THE READER IS TOLD ─────────────────────────────────────────────────
//
// Only for a run of at least MISS_NOTICE_MIN_LOCK_TICKS (≈ 625 ms): the record
// keeps every 3-tick run, the screen says the longer ones. On the 10-video
// replay (2026-12-05) a 3-tick bar said 52 notices, 13 of them over no missed
// card (0.74 per minute of cards in view); 5 ticks said 32, 2 false (0.11 per
// minute), and lost 9 of the 39 true ones — mostly glimpses the reader would
// not have seen either. And only while flipping: a capture in the MISS_CONTEXT_CAPTURE_MS before the miss
// was declared, or a new lock within MISS_CONTEXT_LOCK_MS after it. A single
// card put down out of reach of the size gate and picked up again is a miss by
// the record, and says nothing on screen. The notice is the status line's
// notice (statusLine.ts, priority 1, 2 s), so the arbiter's dwell rules apply.
//
// PURE: no clock, no DOM. Scan.tsx feeds it the auto-capture verdict each tick;
// the offline video replay (scripts/scan-bench/video/session.ts) feeds it the
// same verdicts, which is how the false-notice rate is measured.

import { lookDistance, type CardLook } from '../engine/look'
import { QUIET_MAX, type FireKind, type PresentationState } from './presentation'

/** A run this long of uncovered lock ticks (≈ 375 ms at 8 Hz) is a card the policy could have taken. */
export const MISS_LOCK_TICKS = 3
/** This many ticks in a row with no uncovered lock end the run: the card left. */
export const MISS_LEAVE_TICKS = 3
/** The screen says a miss only for a run this long (≈ 625 ms); shorter ones are recorded only. */
export const MISS_NOTICE_MIN_LOCK_TICKS = 5
/** Flipping context: a capture this recently before the miss... */
export const MISS_CONTEXT_CAPTURE_MS = 3_000
/** ...or a new lock this soon after it. */
export const MISS_CONTEXT_LOCK_MS = 1_500
/** What the pill says (statusLine.ts notice). */
export const MISSED_NOTICE = 'Missed one — hold it a moment'

export interface MissTick {
  /** Caller's clock, ms (the presentation machine's). */
  now: number
  /** The locked track this tick, or null. */
  lockId: number | null
  /** The lock's look this tick (EngineState.look), or null. On a fire tick, the capture's look. */
  look: CardLook | null
  /** The presentation machine's state as this tick classed it (autoCapture verdict `presentation.state`, before any fire). */
  state: PresentationState
  /** What the machine would fire on this lock, gates aside (`verdict.kind`). */
  candidate: FireKind | null
  /** A capture started on this tick (automatic, or the reader's press). */
  fired: boolean
  /** The gates, as the auto-capture verdict reported them this tick. */
  busy: boolean
  tooFar: boolean
  focusWait: boolean
  cardBack: boolean
}

/** The `episode-miss` trace event: numbers only. */
export interface EpisodeMiss {
  /** Uncovered lock ticks in the run. */
  lockTicks: number
  /**
   * Which gate held each of those ticks. `unsteady`: the machine had no fire to
   * offer (after a break, not yet settled; or inside the photosensitivity gap).
   * `busy`: a previous capture still held the pipeline. `size` / `focus`: the
   * size and focus gates (sizeGate.ts, focusGate.ts).
   */
  gates: { size: number; focus: number; busy: number; unsteady: number }
  /** Ticks in the run judged the last capture's card leaving (not counted in lockTicks). */
  departTicks: number
  /** Run length, first uncovered lock tick to last, ms. */
  runMs: number
  /** From the previous capture to the run's first lock tick, ms; null with no capture yet. */
  msSincePrevCapture: number | null
}

export interface MissStep {
  /** A miss declared on this tick (the record), or null. */
  miss: EpisodeMiss | null
  /** Tell the reader now. At most once per miss, and only in the flipping context. */
  notice: boolean
}

export interface MissWatch {
  /** Once per detect tick, after the auto-capture decision. */
  observe(t: MissTick): MissStep
  /** A capture started outside the tick (the reader's press): the run in progress was taken. */
  fired(now: number, trackId: number | null, look: CardLook | null): void
  /** Forget the run in progress and any pending notice (leaving Step 1, the bin expanded). */
  reset(): void
}

interface Run {
  firstAt: number
  lastAt: number
  lockTicks: number
  departTicks: number
  gates: EpisodeMiss['gates']
  absent: number
}

/**
 * The thresholds, injectable so the offline replay can sweep them
 * (scripts/scan-bench/video/missed_resim.ts). Defaults are the shipping values.
 */
export interface MissTuning {
  lockTicks: number
  leaveTicks: number
  /** A lock this close to the last capture's look is that card leaving. */
  departLookMax: number
  /** Every uncovered tick on the last capture's track is its departure, steady or not. */
  firedTrackDeparts: boolean
  /** Say nothing for a run that started sooner than this after the last capture. */
  noticeMinGapMs: number
  /** Say nothing for a run shorter than this. */
  noticeMinLockTicks: number
}
export const MISS_DEFAULTS: Readonly<MissTuning> = {
  lockTicks: MISS_LOCK_TICKS,
  leaveTicks: MISS_LEAVE_TICKS,
  departLookMax: QUIET_MAX,
  firedTrackDeparts: false,
  noticeMinGapMs: 0,
  noticeMinLockTicks: MISS_NOTICE_MIN_LOCK_TICKS,
}

export function createMissWatch(tuning: Partial<MissTuning> = {}): MissWatch {
  const T = { ...MISS_DEFAULTS, ...tuning }
  let run: Run | null = null
  let lastFireAt: number | null = null
  /** The track the last capture was taken on: its departure is not a new card. */
  let firedTrack: number | null = null
  /** ...and its look: a lock that still looks like it is that card. */
  let firedLook: CardLook | null = null
  /** A miss declared outside the flipping context, waiting MISS_CONTEXT_LOCK_MS for a new lock. */
  let pending: { at: number } | null = null

  const fired = (now: number, trackId: number | null, look: CardLook | null) => {
    run = null
    pending = null
    lastFireAt = now
    firedTrack = trackId
    firedLook = look
  }

  return {
    fired,
    observe(t) {
      let miss: EpisodeMiss | null = null
      let notice = false

      if (t.fired) {
        // The next card arriving and being taken at once still says the
        // reader is flipping: a notice waiting for it is said now.
        notice = !!pending && t.now - pending.at <= MISS_CONTEXT_LOCK_MS
        fired(t.now, t.lockId, t.look)
        return { miss, notice }
      }

      const uncovered = t.lockId !== null && !t.cardBack && t.state !== 'watching'
      const likeLast = !!t.look && !!firedLook && lookDistance(t.look, firedLook) <= T.departLookMax
      const departing = uncovered && (likeLast || (t.lockId === firedTrack && (T.firedTrackDeparts || t.candidate === null)))
      const counts = uncovered && !departing

      // A pending notice waits for the next card: a new uncovered lock.
      if (pending) {
        if (t.now - pending.at > MISS_CONTEXT_LOCK_MS) pending = null
        else if (counts) {
          pending = null
          notice = true
        }
      }

      if (departing && run) run.departTicks++
      if (counts) {
        run ??= { firstAt: t.now, lastAt: t.now, lockTicks: 0, departTicks: 0, gates: { size: 0, focus: 0, busy: 0, unsteady: 0 }, absent: 0 }
        run.lockTicks++
        run.lastAt = t.now
        run.absent = 0
        if (t.candidate === null) run.gates.unsteady++
        else if (t.busy) run.gates.busy++
        else if (t.tooFar) run.gates.size++
        else if (t.focusWait) run.gates.focus++
      } else if (run) {
        run.absent++
        if (run.absent >= T.leaveTicks) {
          if (run.lockTicks >= T.lockTicks) {
            miss = {
              lockTicks: run.lockTicks,
              gates: run.gates,
              departTicks: run.departTicks,
              runMs: Math.round(run.lastAt - run.firstAt),
              msSincePrevCapture: lastFireAt === null ? null : Math.round(run.firstAt - lastFireAt),
            }
            const sayable =
              run.lockTicks >= T.noticeMinLockTicks && (lastFireAt === null || run.firstAt - lastFireAt >= T.noticeMinGapMs)
            if (!sayable) {
              // Recorded, not said.
            } else if (lastFireAt !== null && t.now - lastFireAt <= MISS_CONTEXT_CAPTURE_MS) notice = true
            else pending = { at: t.now }
          }
          run = null
        }
      }
      return { miss, notice }
    },

    reset() {
      run = null
      pending = null
      firedTrack = null
      firedLook = null
    },
  }
}
