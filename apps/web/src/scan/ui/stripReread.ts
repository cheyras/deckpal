// THE STRIP RE-READ — more frames of the card the scanner just took, read for the
// printed key, while the card is still in view.
//
// ── WHY ─────────────────────────────────────────────────────────────────────
//
// The owner's 2026-11-27 White Flare session: Energy Retrieval prints
// `WHT 082/086` and was still asked about, because the capture crop's strip
// read nothing. With nothing printed read, its picture (shared with sv01-171)
// cannot pick the printing, and the guard asks. PR #416 measured why: the
// shipped OCR finds a number pair on 29 of 117 real full-resolution crops, and
// re-reading the SAME crop harder adds as many wrong numbers as right ones.
// What it does not have is another frame — and after a capture the card usually
// stays put (the presentation episode is WATCHING it, #419), so the camera is
// still handing the engine fresh frames of exactly that card.
//
// So: while the episode watches the card it just took, on the same lock, the
// engine warps up to `maxFrames` more crops of it (`ScanEngine.capture`, the
// capture's own warp). They are read strip band only (`ocr.readStrip`), and the
// key they agree on is believed (`ocr/stripVote.ts` — one frame alone never is;
// a pair the capture read itself is replaced only when the frames outvote it,
// and then only if the resolve leg finds it consistent, `stripOverride.ts`).
//
// ── WHERE IT SITS, AND WHAT IT COSTS ───────────────────────────────────────
//
// NOT ON THE CAPTURE PATH. The shutter, the tray flight and the next card are
// untouched: frames are grabbed on later engine ticks, and the reads run after
// the capture's own read, inside the narrowing pass that nothing on the capture
// path awaits. The capture's thumbnail stays pending on the stack a little
// longer when its strip was unreadable, and lands once — the 2026-09-07 ruling
// ("it should NOT land as needs you and then upgrade itself") is kept by making
// the re-read part of the read, not a later answer.
//
//   * frames are read as they arrive, sequentially, and reading stops the
//     moment more frames could not change the answer (`stripVoteSettled`): a
//     read that found its own pair usually stops after the first one or two
//     frames that agree with it; a read with none stops once a pair has won
//     or none can;
//   * at most `maxFrames` strip reads, bounded by `deadlineMs` from the shutter.
//   * each grab is one warp + JPEG encode on the main thread (the capture's own
//     cost), on a tick where nothing else is captured.
//
// PURE BUT FOR THE TIMER: the clock is passed in, the grab and the read are
// injected, so the plan and the bookkeeping run under node (the offline replay
// calls `pickRereadFrames`, the same plan).

import type { OcrRead } from '../ocr/pipeline'
import { combineStripReads, stripVoteSettled, type StripFields, type VotedRead } from '../ocr/stripVote'

export interface RereadTuning {
  /** Frames grabbed per capture, at most. */
  maxFrames: number
  /** Gap from the shutter to the first grab, and between grabs: frames this
   *  close together share their blur. */
  minGapMs: number
  /** Grabs stop this long after the shutter. */
  windowMs: number
  /** The engine's focus measure (EngineState.sharpness) a grab needs, or null
   *  for none. A null measurement never holds a grab (focusGate.ts's rule). */
  minSharpness: number | null
  /** The re-reads must have reported this long after the shutter, or the vote
   *  is taken over what has. */
  deadlineMs: number
}

export const REREAD_DEFAULTS: Readonly<RereadTuning> = {
  maxFrames: 4,
  minGapMs: 250,
  windowMs: 2500,
  minSharpness: null,
  deadlineMs: 7000,
}

/** One candidate frame, as the plan sees it. */
export interface RereadCandidate {
  /** Since the shutter. */
  dtMs: number
  sharpness: number | null
}

/** The plan, online: is this tick's frame one to grab? */
export function createRereadPlan(t: RereadTuning = REREAD_DEFAULTS) {
  let taken = 0
  let last = 0 // the shutter
  return {
    offer(c: RereadCandidate): boolean {
      if (taken >= t.maxFrames || c.dtMs > t.windowMs) return false
      if (c.dtMs - last < t.minGapMs) return false
      if (t.minSharpness != null && c.sharpness != null && c.sharpness < t.minSharpness) return false
      taken++
      last = c.dtMs
      return true
    },
    /** No more frames will be taken. */
    done(dtMs: number): boolean {
      return taken >= t.maxFrames || dtMs > t.windowMs
    },
  }
}

/** The same plan over a recorded list of eligible frames (the offline replay). */
export function pickRereadFrames<C extends RereadCandidate>(frames: readonly C[], t: RereadTuning = REREAD_DEFAULTS): C[] {
  const plan = createRereadPlan(t)
  return [...frames].sort((a, b) => a.dtMs - b.dtMs).filter((f) => plan.offer(f))
}

/** Read re-reads in order until the vote cannot change (no capture pair): a
 *  pair has won by more than the frames left could take back, or no pair can
 *  reach agreement. `stripVoteSettled` with the capture's read is the general form. */
export function voteSettled(reads: readonly (StripFields | null)[], remaining: number): boolean {
  return stripVoteSettled(null, reads, remaining)
}

/** What the scan screen tells the re-reads on every engine tick. */
export interface RereadTick {
  now: number
  /** The presentation episode's capture and whether it is WATCHING
   *  (`presentation.current()`). */
  episodeCaptureId: string | null
  watching: boolean
  /** The engine's lock this tick, and its focus measure. */
  lockedTrackId: number | null
  sharpness: number | null
}

export interface StripRereadDeps {
  /** Warp one more crop of the track (ScanEngine.capture's blob). May throw. */
  grab(trackId: number): Promise<Blob>
  /** The strip read of a crop (`ocrNarrow.readStripFields`). Never throws; null
   *  when nothing could be read. */
  read(blob: Blob): Promise<StripFields | null>
}

interface Session {
  trackId: number
  t0: number
  plan: ReturnType<typeof createRereadPlan>
  grabs: Promise<Blob | null>[]
  closed: boolean
  close: () => void
  closedP: Promise<void>
  /** Resolves when the next grab is pushed (or the session closes). */
  arrived: Promise<void>
  wake: () => void
}

export type { VotedRead }

export interface StripRereads {
  /** A capture fired on this track: start watching for its re-read frames. */
  open(captureId: string, trackId: number, now: number): void
  /** One engine tick. Grabs a frame when the plan wants one. */
  tick(t: RereadTick): void
  /**
   * The capture's read after the vote over the re-reads (`combineStripReads`),
   * read as they arrive and stopped as soon as more could not change it.
   * Never throws.
   *
   * `startedAt`: when the capture's PROCESSING started (processingQueue.ts). The
   * frames are the shutter's (the window runs from `open`), but the reading
   * deadline runs from whichever is later, so a capture that waited its turn in
   * the queue is not past its deadline before it is read (owner request
   * 2026-12-06).
   */
  settle(captureId: string, read: OcrRead | null, now: () => number, startedAt?: number): Promise<VotedRead | null>
  /** Forget a capture (it failed, or the scanner is leaving). */
  drop(captureId: string): void
  /** Captures still holding frames, for tests and teardown. */
  readonly pending: number
}

export function createStripRereads(deps: StripRereadDeps, tuning: RereadTuning = REREAD_DEFAULTS): StripRereads {
  const sessions = new Map<string, Session>()

  // A promise, or `fallback` after `ms` — whichever is first, with the timer
  // cleared either way.
  const within = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<T>((r) => {
      timer = setTimeout(() => r(fallback), Math.max(0, ms))
    })
    return Promise.race([p, late]).finally(() => clearTimeout(timer))
  }

  return {
    open(captureId, trackId, now) {
      let close: () => void = () => {}
      const closedP = new Promise<void>((r) => {
        close = r
      })
      const s: Session = {
        trackId,
        t0: now,
        plan: createRereadPlan(tuning),
        grabs: [],
        closed: false,
        close,
        closedP,
        arrived: Promise.resolve(),
        wake: () => {},
      }
      const rearm = () => {
        s.arrived = new Promise<void>((r) => {
          s.wake = () => {
            rearm()
            r()
          }
        })
      }
      rearm()
      s.close = () => {
        s.closed = true
        close()
        s.wake()
      }
      sessions.set(captureId, s)
    },

    tick(t) {
      for (const [id, s] of sessions) {
        if (s.closed) continue
        const dt = t.now - s.t0
        // Only the episode's own card, still watched: a break, a new capture
        // or the window's end closes the session for good.
        if (t.episodeCaptureId !== id || !t.watching || s.plan.done(dt)) {
          s.close()
          continue
        }
        if (t.lockedTrackId !== s.trackId) continue
        if (!s.plan.offer({ dtMs: dt, sharpness: t.sharpness })) continue
        s.grabs.push(deps.grab(s.trackId).catch(() => null))
        s.wake()
        if (s.plan.done(dt)) s.close()
      }
    },

    async settle(captureId, read, now, startedAt) {
      const s = sessions.get(captureId)
      if (!s) return read
      try {
        const deadline = Math.max(s.t0, startedAt ?? s.t0) + tuning.deadlineMs
        const windowEnd = s.t0 + tuning.windowMs
        const reads: (StripFields | null)[] = []
        // Frames that could still report: the ones grabbed and unread, plus the
        // ones the plan may yet grab while the window is open.
        const remaining = () => (s.closed ? s.grabs.length : tuning.maxFrames) - reads.length
        for (;;) {
          if (!s.closed && now() >= windowEnd) s.closed = true
          if (stripVoteSettled(read, reads, remaining())) break
          if (now() >= deadline) break
          const i = reads.length
          if (i < s.grabs.length) {
            const blob = await within(s.grabs[i]!, deadline - now(), null)
            reads.push(blob ? await within(deps.read(blob), deadline - now(), null) : null)
            continue
          }
          if (s.closed) break
          // Wait for the next grab, the session's end or the window's. A wait
          // that ran out IS the window's end, whatever the clock says.
          const woke = await within(
            s.arrived.then(() => true),
            Math.min(windowEnd, deadline) - now(),
            false,
          )
          if (!woke) s.closed = true
        }
        s.closed = true
        return combineStripReads(read, reads)
      } catch {
        return read
      } finally {
        sessions.delete(captureId)
      }
    },

    drop(captureId) {
      sessions.get(captureId)?.close()
      sessions.delete(captureId)
    },

    get pending() {
      return sessions.size
    },
  }
}
