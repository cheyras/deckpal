// ON-DEVICE OCR — the whole lane's public surface.
//
// PaddleOCR PP-OCRv4 mobile (Chinese det + rec) under the ORT-web session the
// scanner already loads, running the two-pass 3× ROI recipe from
// `roadmap/plans/card-scanner-redesign/p2-work/ocr/bakeoff/REPORT.md` §3.
// On the 21 real 480×670 crops the pipeline produces:
//
//   collector number      100 %      set badge (vocabulary-resolved)   67 %
//   number + denominator  100 %      card name (exact)                 76 %
//   WRONG READS OF ANY OF THEM: 0
//
// ── WHAT THIS IS FOR, AND WHAT IT IS NOT FOR ───────────────────────────────
//
// It is for NARROWING a phash result that has already been asked for. §6.3:
// "OCR must not sit on the capture path" — the whole unsuppressed capture is
// 0.67 s and this is projected at 1.8-3.4 s on the owner's iPhone, so putting it
// ahead of the matcher would undo the entire latency win the scanner rebuild
// bought. The shape is: fire the capture and the existing phash query
// immediately, run this in parallel, and let the result narrow or confirm the
// candidate list when it lands.
//
// It is NOT an identifier on its own, and nothing here should grow into one.
// The API owns the resolution ladder (`apps/api/src/scan/resolve.ts`,
// CROSSWALK §7.3), because the ladder needs the catalogue.
//
// ── THE CONTRACT IS "NULL RATHER THAN WRONG" ───────────────────────────────
//
// Every field is null unless it is believed, and `fields.ts` is where that is
// enforced. One deliberate exception, stated so nobody has to discover it: the
// NAME is a ranking signal and may be approximate. See that module's header.

export { extractFields, cleanNameLine, resolveSetCode, normaliseBadge, eliminatedByDenominator, levenshtein } from './fields'
export type { OcrFields, RoiRead } from './fields'
export { PRINTED_SETS, PRINTED_DENOMINATOR, PRINTED_SET_ID } from './codes'
export type { PrintedSet } from './codes'
export { readCornerPair, sameCornerPair } from './fields'
export type { Glyph, NumberPair } from './fields'
export { ROIS, ROI_SCALE, CORNER_SCALES, DET_BASE_SIZE, roiPixels, detInputSize } from './rois'
export type { Roi, RoiName } from './rois'
export { ocrEnabled, readOcrOverride, OCR_OVERRIDE_KEY } from './flag'
export type { OcrFlagInputs } from './flag'
export { loadOcrSession, resetOcrSession, ocrSessionStarted } from './session'
export type { OcrSession } from './session'
export { readFields, readRoi, readLines, readGlyphLines, readCorner } from './pipeline'
export type { OcrRead, OcrPass, OcrLine, RoiInput, FullCropInput, FullCropSource, CornerSource } from './pipeline'
export { extractFullCropFields, normaliseBodyLines, shouldEscalate, MAX_BODY_LINES, MAX_BODY_LINE_CHARS } from './escalate'
export type { PlacedLine } from './escalate'
export { cropRois, cropFullCard, cropCorner } from './capture'
export type { RoiRaster } from './capture'
export { combineStripReads, voteStrip, STRIP_AGREE_MIN } from './stripVote'
export type { StripFields, StripVote } from './stripVote'

import { cropCorner, cropFullCard, cropRois } from './capture'
import { readFields, type OcrRead } from './pipeline'
import { loadOcrSession } from './session'
import type { StripFields } from './stripVote'

/**
 * STAGE 1 — start fetching the 15.6 MB, in the background, and never throw.
 *
 * Call this once the camera is live and the DETECTOR IS READY, not before. The
 * detector is what makes the scanner work; this is what makes it work better,
 * and a lane that competes with LC050's own 19 MB for the first seconds of a
 * scanning session would be a straight regression on time-to-first-capture.
 *
 * Failure is swallowed on purpose. A download that does not complete leaves the
 * scanner exactly as it is without this lane, which is a working scanner;
 * surfacing "OCR could not load" to a reader who never asked for OCR would be
 * noise. `readCard` below reports the failure to its own caller, where there IS
 * someone waiting on an answer.
 */
export function warmOcr(): void {
  void loadOcrSession().catch(() => {
    // Deliberately silent — see above. The next `readCard` retries, because
    // `loadOcrSession` clears its cache on rejection.
  })
}

/**
 * STAGE 2 — read one rectified card crop.
 *
 * `source` is the rectified capture (an `ImageBitmap` of the JPEG the scanner
 * already produced, 480×670 per `rectify.ts`'s `CARD_RECT_WIDTH`). The ROIs are
 * fractions of THAT crop and already absorb `CAPTURE_MARGIN`; handing this the
 * raw camera frame instead would read the ROI bands off the wrong rectangle and
 * return confident nonsense, so the argument is the rectified image or nothing.
 *
 * NEVER OCR THE 229×320 TELEMETRY CROP (REPORT.md §9.4). At that size the number
 * reads 0 % on PERFECT input and the configurations that read the most numbers
 * read most of them WRONG — it is not a degraded input, it is a hazardous one.
 */
export async function readCard(source: CanvasImageSource, width: number, height: number): Promise<OcrRead> {
  const session = await loadOcrSession()
  // The third argument is the ESCALATION RUNG (2026-09-06 ruling) and it is a
  // thunk, not a value: `readFields` only calls it when the two bands came back
  // with no name and no number, so a card the shipped recipe can read never
  // prepares this crop and never runs the extra detection. See `escalate.ts`.
  // The fourth is the CORNER RUNG (2026-10-10), a thunk on the same terms: only
  // a read whose strip found no number prepares the bottom-right corner, where a
  // pre-2017 card prints its `93/102`. See `pipeline.readCorner`.
  return readFields(
    session,
    cropRois(source, width, height),
    () => cropFullCard(source, width, height),
    (scale) => cropCorner(source, width, height, scale),
  )
}

/**
 * A RE-READ of a later frame of the same card: the STRIP BAND ONLY, for the strip
 * vote (`stripVote.ts`, driven by `scan/ui/stripReread.ts`).
 *
 * No name band (the capture's read has the name), no corner rung and no
 * escalation: a re-read exists to find the printed key, and every extra rung
 * would be paid on exactly the frames that read nothing — which, on a blurred
 * strip, is most of them. One detection over the strip raster (~0.56 of the name
 * band's pixels) and the recogniser over the lines it finds.
 */
export async function readStrip(source: CanvasImageSource, width: number, height: number): Promise<StripFields> {
  const session = await loadOcrSession()
  const read = await readFields(session, cropRois(source, width, height, ['strip']))
  return stripOf(read)
}

/** The strip's fields of a read. */
export function stripOf(read: OcrRead): StripFields {
  const base: StripFields = read.badgeText
    ? { number: read.number, denominator: read.denominator, setCode: read.setCode, badgeText: read.badgeText }
    : { number: read.number, denominator: read.denominator, setCode: read.setCode }
  return read.numberBare ? { ...base, numberBare: true } : base
}
