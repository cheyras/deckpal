// The evidence channel. Sends a frame + its detection state to the same
// endpoint `apps/web/src/routes/dev/scan-harness.html`'s `uploadFlag()`
// posts to (`GET/POST /dev/scan-flags`) via `api.scanFlag` — the SAME
// `{ png, meta }` shape, so the harness and the shipped scanner feed one
// fix-bench. Routed through `lib/api.ts` (not a hand-rolled fetch) so it
// carries the app's real auth and survives the cloud/self-host base-path
// split; see `scripts/check-api-base.mjs`'s header for why that matters.
import { api } from '../../lib/api'
import { PIPELINE_VERSION } from '../engine/frame'
import { ocrEnabled, readOcrOverride } from '../ocr/flag'
import { noteDroppedEvent, postEvent, recorderSuspended } from './eventPost'

// ---------------------------------------------------------------------------
// FEATURE FLAGS
// ---------------------------------------------------------------------------
//
// A collision of vocabulary worth naming, because this file now holds two
// unrelated meanings of the word. Everything BELOW this block is about *scan
// flags* — the evidence channel, a reader pressing "report" on a bad capture.
// This one constant is a *feature flag*. They share a filename and nothing else.

/**
 * THE ON-DEVICE OCR LANE (`scan/ocr/**`) — ON in dev and in Vercel previews,
 * ON on deckpal.app FOR THE OWNER (2026-10-09), OFF for everyone else on
 * production and on self-host.
 *
 * The hostname and the override are read once at module load; who is signed in
 * is the caller's (`Scan.tsx` passes `Access.isOwner`, read once per page, so no
 * capture can straddle a change). The rule, its reasoning and its tests live in
 * `scan/ocr/flag.ts` (a pure predicate, because this module imports
 * `lib/api.ts` and so cannot be loaded by a plain Node test process — the same
 * reason `eventPost.ts` was split out of it).
 *
 * What it gates is 15.6 MB of lazily-fetched ONNX weights (REPORT.md §5.2) and a
 * second inference session on a WASM runtime with live iOS crash reports against
 * it (`engine/model.ts`'s header). The owner's phone has run it through two
 * field sessions; nobody else's has. `localStorage['deckpal.ocr']` still wins
 * in both directions.
 */
const OCR_HOST = typeof location === 'undefined' ? '' : location.hostname
const OCR_OVERRIDE = readOcrOverride()
export function ocrEnabledFor(owner: boolean): boolean {
  return ocrEnabled({ dev: !!import.meta.env.DEV, hostname: OCR_HOST, override: OCR_OVERRIDE, owner })
}

/** Re-encode any image blob through a canvas so the upload is always a real
 *  PNG regardless of the source type — a capture is a JPEG; the sidecar
 *  format the fix bench reads assumes PNG (see scan-harness.html's own
 *  `flagCurrentFrame`, which does the same re-encode from raw pixels). */
async function blobToPngBase64(blob: Blob): Promise<string> {
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('this browser could not prepare the report image')
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close?.()
  const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  releaseCanvas(canvas)
  if (!pngBlob) throw new Error('this browser could not prepare the report image')
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const s = String(reader.result || '')
      const i = s.indexOf(',')
      resolve(i >= 0 ? s.slice(i + 1) : s)
    }
    reader.onerror = () => reject(reader.error ?? new Error('could not read the report image'))
    reader.readAsDataURL(pngBlob)
  })
}

export async function uploadScanFlag(blob: Blob, meta: Record<string, unknown>): Promise<{ id: string }> {
  const png = await blobToPngBase64(blob)
  return api.scanFlag(png, meta)
}

// ---------------------------------------------------------------------------
// The capture-event recorder — the acceptance mechanism for the scanner rebuild
// ---------------------------------------------------------------------------
//
// WHY. Every number this engine has been tuned against comes from ONE corpus of
// 87 frames shot in one house on one evening, and the 2026-09-03 field test
// showed the product failing in ways that corpus cannot express: a reticle
// mis-sized against a viewport the corpus has no concept of, auto-captures of
// table clutter the corpus never contained, and a capture pipeline that could
// wedge on a network the corpus never used. Fixes measured against a proxy are
// how a "67.9% offline engine delivered a 32.1% experience" (PHASE0-CLOSEOUT
// §2.8) happened the first time.
//
// So the product records its OWN evidence: on every capture, the frame the
// engine actually saw, the thumbnail the reader actually got, and the full gate
// state that produced them. The next session is then self-documenting, and the
// next fix is measured against the OWNER'S captures rather than against ours.
//
// PRIVACY AND COST, STATED PLAINLY. This posts camera frames to the dev flag
// endpoint. It is therefore behind the same dev-flag channel `uploadScanFlag`
// already uses (`/dev/scan-flags`, owner-visible), it never fires unless that
// channel is enabled, and every failure is swallowed: instrumentation that can
// break a capture is worse than no instrumentation.

/** Downscale a frame before upload — the endpoint caps a post at ~3 MB and a
 *  full-resolution PNG of a 1080p frame is well past it. 640 on the long side
 *  keeps every quad judgeable by eye at a fraction of the bytes. */
const EVENT_FRAME_LONG_SIDE = 640

/** Lock events are throttled to this interval: `locked` goes non-null on most
 *  ticks of a good presentation, and one post per tick would be a flood. */
const LOCK_EVENT_MIN_GAP_MS = 2_000

let lastLockEventAt = 0

// The posting POLICY — the owner-gate removal and the backoff that replaced it
// — lives in ./eventPost so it can be unit-tested without dragging `lib/api`
// (and its `import.meta.env` read) into a node process. Re-exported here so
// callers still have one import for the recorder.
export { MAX_CONSECUTIVE_FAILURES, noteDroppedEvent, postEvent, recorderSuspended, __setFlagPoster } from './eventPost'

/**
 * Give a canvas's backing store back NOW. iOS Safari caps the memory every
 * canvas on the page may hold together and frees a detached canvas only when
 * the garbage collector gets round to it; past the cap, getContext returns null
 * and toBlob yields nothing. The recorder makes a 640 px canvas for every lock
 * event, capture and identity event, so a long session ran into that cap: on
 * 2026-11-26 the owner's phone recorded the first 15 of ~80 captures and then
 * nothing for 35 minutes, while every scan request kept succeeding. A canvas
 * sized to zero holds no backing store.
 */
function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0
  canvas.height = 0
}

async function downscaledPngBase64(source: CanvasImageSource, w: number, h: number, longSide: number): Promise<string | null> {
  if (!w || !h) return null
  const s = Math.min(1, longSide / Math.max(w, h))
  const cw = Math.max(1, Math.round(w * s))
  const ch = Math.max(1, Math.round(h * s))
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(source, 0, 0, cw, ch)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  releaseCanvas(canvas)
  if (!blob) return null
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const str = String(reader.result || '')
      const i = str.indexOf(',')
      resolve(i >= 0 ? str.slice(i + 1) : str)
    }
    reader.onerror = () => reject(reader.error ?? new Error('could not read the event image'))
    reader.readAsDataURL(blob)
  })
}

/**
 * THE CROP THE IDENTIFIER READ, BYTE FOR BYTE — `meta.rectifiedJpeg`, 2026-10-09.
 *
 * `rectifiedPng` is a 320 px re-encode, fine for judging a crop by eye and too
 * small to replay identification on: the device's OCR reads the 480×670 JPEG,
 * and at 229×320 it reads almost nothing (`ocrNarrow.ts`). The scan benchmark
 * (scripts/scan-bench) could score OCR on only 85 of 256 real crops for exactly
 * this reason. So the capture's own JPEG rides along unchanged — the bytes
 * `/api/scan` and the OCR lane were handed — and at ~40 KB it is SMALLER than
 * the PNG beside it.
 *
 * Capped, because a non-camera path could hand over something large and the
 * endpoint's post limit is ~3 MB for the whole record.
 */
const RECTIFIED_JPEG_MAX_BYTES = 400_000

async function capturedJpegBase64(blob: Blob | null): Promise<string | null> {
  if (!blob || blob.size === 0 || blob.size > RECTIFIED_JPEG_MAX_BYTES || !/jpe?g/i.test(blob.type)) return null
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(bin)
  } catch {
    return null
  }
}

/**
 * How long the recorder will hold a snapshotted capture waiting for its
 * `outcome` before posting without one.
 *
 * Must comfortably exceed `deadline.IDENTIFY_TIMEOUT_MS`, because the outcome it
 * waits for is that identify's result — but it is a hard local cap all the same:
 * a caller's promise must never be able to wedge the recorder and lose the
 * capture record entirely. Late is acceptable; missing is not.
 */
const OUTCOME_WAIT_MS = 15_000

export interface CaptureEventInput {
  /** The live <video>, read at capture time — the frame the engine saw. */
  video: HTMLVideoElement | null
  /** The rectified JPEG the reader is actually shown in the incoming stack. */
  rectified: Blob | null
  /** Everything that produced the decision. */
  detail: Record<string, unknown>
  /**
   * WHAT THE MATCHER SAID — merged into the record once it answers.
   *
   * The 2026-09-04 owner session could not be scored: 42 captures, and matcher
   * output existed only for the 21 the owner happened to press *report* on, so
   * every accuracy number the session produced was conditional on having been
   * reported — measured on the failure population by construction. The unbiased
   * top-1 rate was simply unmeasurable.
   *
   * The frame and the rectified crop are still snapshotted BEFORE this is
   * awaited, so the scene the record describes is the one the quad was measured
   * against; only the POST waits. Resolve with null (or never resolve, and eat
   * the `OUTCOME_WAIT_MS` cap) and the record lands exactly as it did before.
   */
  outcome?: Promise<Record<string, unknown> | null>
}

/**
 * Record ONE capture — auto or manual — as `meta.type = 'capture-event'`.
 *
 * `png` is the raw working frame; the rectified thumbnail rides along as
 * `meta.rectifiedPng` so a reviewer can put "what the camera saw" and "what the
 * reader got" side by side, which is the single comparison that would have
 * caught the raw-looking thumbnails immediately.
 */
export async function recordCaptureEvent(input: CaptureEventInput): Promise<void> {
  try {
    // No pre-flight permission check — see MAX_CONSECUTIVE_FAILURES. The only
    // thing consulted before doing work is our own backoff.
    if (recorderSuspended()) return
    const v = input.video
    if (!v || !v.videoWidth || !v.videoHeight) return
    const framePng = await downscaledPngBase64(v, v.videoWidth, v.videoHeight, EVENT_FRAME_LONG_SIDE)
    if (!framePng) return noteDroppedEvent()
    let rectifiedPng: string | null = null
    if (input.rectified) {
      try {
        const bmp = await createImageBitmap(input.rectified)
        rectifiedPng = await downscaledPngBase64(bmp, bmp.width, bmp.height, 320)
        bmp.close?.()
      } catch {
        rectifiedPng = null
      }
    }
    const rectifiedJpeg = await capturedJpegBase64(input.rectified)
    // THE SNAPSHOT IS DONE; only the POST waits. See `CaptureEventInput.outcome`.
    let outcome: Record<string, unknown> | null = null
    if (input.outcome) {
      outcome = await Promise.race([
        input.outcome.catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), OUTCOME_WAIT_MS)),
      ])
    }
    await postEvent(framePng, {
      type: 'capture-event',
      epochMs: Date.now(),
      source: 'scan-capture-event',
      // UNITS. `frame` is the CANONICAL frame and comes from the caller's engine
      // state, exactly as the lock recorder's does — it used to be set here from
      // `v.videoWidth/videoHeight`, which put the sensor's 960x1280 next to a
      // quad in canonical 416 space in one record, so any reader normalising a
      // capture quad by its own `frame` got garbage. The sensor dimensions are
      // still worth having (they are what maps a canonical quad back to sensor
      // pixels, and what says which way the phone was held), so they are here
      // under their own name instead of impersonating the frame.
      stream: { width: v.videoWidth, height: v.videoHeight },
      // Which frame spec these coordinates are in. `frame.PIPELINE_VERSION`
      // exists so a recorded quad can be read against the pipeline that produced
      // it; a record that does not carry it makes the next reader guess.
      pipelineVersion: PIPELINE_VERSION,
      rectifiedPng,
      rectifiedJpeg,
      ...input.detail,
      ...(outcome ?? {}),
    })
  } catch {
    // Instrumentation must never take a capture down with it.
  }
}

/** The identity record's own thumbnail. Smaller than the capture event's 320,
 *  because the capture event ALREADY carries the frame and the 320 crop under
 *  the same `captureId` — this one only has to be big enough to see which card
 *  the record is talking about while reading it. */
const IDENTITY_EVENT_LONG_SIDE = 160

/**
 * Record HOW ONE CAPTURE'S IDENTITY SETTLED, as `meta.type = 'identity-event'`.
 *
 * ── WHY THIS IS NOT ON THE CAPTURE EVENT ────────────────────────────────────
 *
 * It looks like it belongs in `recordCaptureEvent`'s `outcome`, beside the
 * matcher's verdict, and it does not — for two reasons and the second is the
 * hard one.
 *
 *  1. THE DEADLINE. `OUTCOME_WAIT_MS` is 15 s and its comment is explicit that
 *     it is a hard local cap: "a caller's promise must never be able to wedge
 *     the recorder and lose the capture record entirely. Late is acceptable;
 *     missing is not." The identity race runs to `IDENTITY_BACKSTOP_MS` (12 s
 *     since 2026-09-07, where it was a 6 s deadline before) and the narrowing
 *     behind it to `OCR_NARROW_TIMEOUT_MS` (20 s) — and the escalation rung
 *     added to that budget. Hanging the capture record on it would trade a
 *     record that always lands for one that sometimes does not, on exactly the
 *     slow captures worth recording.
 *
 *  2. THE READER ANSWERS LATE, AND SOMETIMES MUCH LATER. `picked` and `retaken`
 *     are outcomes a person produces, possibly a minute after the capture and
 *     possibly after several other cards have been scanned. There is no promise
 *     that can be resolved with them at capture time, so a capture-event field
 *     could only ever have held the machine's half.
 *
 * So: a separate post, correlated by `captureId`, which the capture event now
 * carries in its own `detail`. A capture emits at most two of these — one when
 * the race settles, one more if the reader then acts on a `needs-you` thumbnail
 * — and the pair is itself the interesting record, because "the machine said
 * needs-you and the reader picked the phash top hit anyway" is a different
 * finding from either half alone.
 */
export async function recordIdentityEvent(input: {
  /** The rectified JPEG — the same crop OCR read and the matcher matched. */
  rectified: Blob | null
  /** Ties this to its `capture-event`. */
  captureId: string
  /** From `identity.identityRecord`, already shaped. */
  detail: Record<string, unknown>
}): Promise<void> {
  try {
    if (recorderSuspended()) return
    if (!input.rectified) return
    const bmp = await createImageBitmap(input.rectified)
    const png = await downscaledPngBase64(bmp, bmp.width, bmp.height, IDENTITY_EVENT_LONG_SIDE)
    bmp.close?.()
    if (!png) return noteDroppedEvent()
    await postEvent(png, {
      type: 'identity-event',
      epochMs: Date.now(),
      source: 'scan-identity-event',
      captureId: input.captureId,
      pipelineVersion: PIPELINE_VERSION,
      ...input.detail,
    })
  } catch {
    // As everywhere in this file: instrumentation must never take a capture
    // down with it.
  }
}

/**
 * Record a LOCK — the moment auto-capture becomes possible — as
 * `meta.type = 'lock-event'`, throttled to one every LOCK_EVENT_MIN_GAP_MS.
 *
 * This is the record that answers "what was it looking at when it decided to
 * fire", including for the locks that DON'T become captures because the
 * presentation episode is still watching the card they show.
 */
export async function recordLockEvent(video: HTMLVideoElement | null, detail: Record<string, unknown>): Promise<void> {
  const now = Date.now()
  if (now - lastLockEventAt < LOCK_EVENT_MIN_GAP_MS) return
  lastLockEventAt = now
  try {
    if (recorderSuspended()) return
    const v = video
    if (!v || !v.videoWidth || !v.videoHeight) return
    const png = await downscaledPngBase64(v, v.videoWidth, v.videoHeight, EVENT_FRAME_LONG_SIDE)
    if (!png) return noteDroppedEvent()
    await postEvent(png, {
      type: 'lock-event',
      epochMs: now,
      source: 'scan-lock-event',
      // `frame` (canonical) arrives in `detail` from the engine state; the
      // sensor's own dimensions ride along under their own name. Same units
      // discipline as the capture recorder above.
      stream: { width: v.videoWidth, height: v.videoHeight },
      pipelineVersion: PIPELINE_VERSION,
      ...detail,
    })
  } catch {
    // As above.
  }
}

/// ── THE TICK TRACE (v2, 2026-11-27) ─────────────────────────────────────────
//
// The lock recorder above is throttled to one event per 2 s, and every question
// about when the scanner takes a card again lives between two of those: what
// the tracker did while one card was slid off a stack and the next one showed,
// how far the look moved, whether a hand covered the card. This records the
// policy's per-tick state, numbers only (no frame), and posts it every
// TRACE_FLUSH_MS as one `tick-trace` record (the one record type the
// scan-flags endpoint takes without an image).
//
// A row: `t` ms since the trace began; `L` the locked track or null; `k` the
// live tracks as [id, centre x, centre y (canonical px), long side (frame
// fraction x 1000), coasting 0/1]; `v` the verdict as letters (F fire, B card
// back, T too far, W focus wait, Y busy); `st` the presentation machine's state
// (I idle, W watching, B broken, ui/presentation.ts); `d` the look distance it
// classed the tick by and `cls` the class (q quiet, s soft, h hard), with `sp`
// 1 when `d` came from the spot look rather than a lock; `ep` the episode; `bk`
// a break declared on this tick (d disturbed, r drift); `sd` the lock's
// distance to the same track's previous lock look; `ho` has-object; `sh`
// sharpness. Ticks with nothing in frame and nothing watched are skipped; `t`
// says where.
//
// v2 dropped v1's `rn` (distance to the capture behind a refusal) and `rc`
// (live regions): the refusal and the regions are gone. The record also carries
// `events`, the policy events the rows cannot show (see recordTraceEvent):
// `episode-fire`, `repeat-outcome` and (2026-12-05) `episode-miss`. They ride
// inside the tick-trace record, not as records of their own, so the endpoint's
// one image-less type covers them.

export const TICK_TRACE_VERSION = 2
const TRACE_FLUSH_MS = 10_000
const TRACE_MAX_ROWS = 150
let traceRows: Record<string, unknown>[] = []
let traceEvents: Record<string, unknown>[] = []
let traceStartedAt = 0
let traceFirstRowAt = 0

export interface TickTraceRow {
  locked: number | null
  tracks: Array<{ id: number; quad: ReadonlyArray<readonly number[]>; coasting?: boolean }>
  frameSide: number
  verdict: string
  /** The presentation machine's state after this tick. */
  state: 'idle' | 'watching' | 'broken'
  d: number | null
  cls: 'quiet' | 'soft' | 'hard' | null
  fromSpot: boolean
  episode: number | null
  breakKind: 'disturbed' | 'drift' | null
  steadyDistance: number | null
  hasObj: number | null
  sharpness: number | null
}

const r2 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100)

/** One detect tick of the auto-capture policy into the trace. Never throws. */
export function recordTick(row: TickTraceRow): void {
  try {
    if (!row.tracks.length && row.locked === null && row.state === 'idle') return
    const now = Date.now()
    if (!traceStartedAt) traceStartedAt = now
    if (!traceRows.length && !traceEvents.length) traceFirstRowAt = now
    traceRows.push({
      t: now - traceStartedAt,
      L: row.locked,
      k: row.tracks.map((tr) => {
        const q = tr.quad
        const cx = (q[0]![0]! + q[1]![0]! + q[2]![0]! + q[3]![0]!) / 4
        const cy = (q[0]![1]! + q[1]![1]! + q[2]![1]! + q[3]![1]!) / 4
        const d = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)
        const side = Math.max((d(q[0]!, q[1]!) + d(q[2]!, q[3]!)) / 2, (d(q[1]!, q[2]!) + d(q[3]!, q[0]!)) / 2)
        return [tr.id, Math.round(cx), Math.round(cy), Math.round((1000 * side) / Math.max(1, row.frameSide)), tr.coasting ? 1 : 0]
      }),
      v: row.verdict,
      st: row.state === 'idle' ? 'I' : row.state === 'watching' ? 'W' : 'B',
      d: r2(row.d),
      cls: row.cls ? row.cls[0] : null,
      ...(row.fromSpot ? { sp: 1 } : {}),
      ep: row.episode,
      ...(row.breakKind ? { bk: row.breakKind === 'drift' ? 'r' : 'd' } : {}),
      sd: r2(row.steadyDistance),
      ho: r2(row.hasObj),
      sh: row.sharpness === null ? null : Math.round(row.sharpness),
    })
    maybeFlush(now)
  } catch {
    // Instrumentation never breaks the scanner.
  }
}

/**
 * The policy events the rows cannot show, into the same trace (numbers and
 * capture ids only):
 *
 *   episode-fire    a capture opened an episode: `{ep, kind, prevCaptureId,
 *                   captureId, hardTicks, softTicks, brokenMs, vacantTicks}`
 *                   (presentation.ts FireRecord).
 *   repeat-outcome  what identity made of it: `{captureId, same, flagged,
 *                   undone, scanAgain, action}` (repeat.ts). `undone` is the
 *                   label that calibrates the rule — a flagged copy the reader
 *                   undid was a false break.
 *   episode-miss    a card the policy was free to take, locked ≥ 3 ticks, gone
 *                   with no capture (missedFlip.ts, 2026-12-05): `{lockTicks,
 *                   gates: {size, focus, busy, unsteady}, runMs,
 *                   msSincePrevCapture, noticed}`. `{noticed: true, late: true}`
 *                   is a notice that waited for the next card's lock.
 */
export function recordTraceEvent(type: 'episode-fire' | 'repeat-outcome' | 'episode-miss', detail: Record<string, unknown>): void {
  try {
    const now = Date.now()
    if (!traceStartedAt) traceStartedAt = now
    if (!traceRows.length && !traceEvents.length) traceFirstRowAt = now
    traceEvents.push({ type, t: now - traceStartedAt, ...detail })
    maybeFlush(now)
  } catch {
    // As above.
  }
}

function maybeFlush(now: number): void {
  if (traceRows.length >= TRACE_MAX_ROWS || now - traceFirstRowAt >= TRACE_FLUSH_MS) flushTickTrace()
}

/** Post what the trace holds now (also on leaving the page). */
export function flushTickTrace(): void {
  if (!traceRows.length && !traceEvents.length) return
  const rows = traceRows
  const events = traceEvents
  traceRows = []
  traceEvents = []
  void postEvent('', {
    type: 'tick-trace',
    source: 'scan-tick-trace',
    version: TICK_TRACE_VERSION,
    epochMs: Date.now(),
    traceStartedAt,
    pipelineVersion: PIPELINE_VERSION,
    rows,
    events,
  })
}
