// THE STRIP VOTE — the printed key, read off several frames of one card and
// believed only when the frames agree.
//
// ── WHY ─────────────────────────────────────────────────────────────────────
//
// The capture crop is one frame. On the owner's phone its bottom strip is often
// the blurriest part of it, and the single read of it finds a number pair on 29
// of 117 real full-resolution crops (PR #416). Re-reading THAT frame harder
// (a tighter ROI, 4x, inverted, contrast-stretched) bought as many wrong
// numbers as right ones. A different frame is a different draw of the blur, the
// glare and the focus, and a wrong read is a property of one frame's pixels:
// the same wrong number off two independent frames is much rarer than the same
// right one. So more frames are read, and a key that only one frame produced is
// not believed.
//
// ── THE RULES ──────────────────────────────────────────────────────────────
//
//  1. The capture's own read counts as ONE vote for its own pair. Its pair
//     stands unless at least STRIP_AGREE_MIN later frames agree on a DIFFERENT
//     pair (rule 2 and 2b) that also outvotes it — the capture plus every frame
//     that read the capture's pair. Even then the vote only PROPOSES the
//     override: the read carries `overridden` (the capture's own read), and the
//     resolve leg keeps the agreed pair only when the card it resolves to is
//     the one the read name or the picture already point at
//     (`scan/ui/stripOverride.ts`, owner ruling 2026-12-05). A vote that agrees
//     with the capture's pair changes nothing.
//  2. A re-read pair counts only if at least STRIP_AGREE_MIN frames read the
//     SAME number and the SAME denominator, and no other pair has as many
//     votes. One frame alone is never enough, whatever it read.
//  3. The badge rides on the pair. A frame's set code is already cross-checked
//     against that frame's own denominator (`fields.resolveSetCode`); a code is
//     taken only from frames whose pair is the agreed one, by majority, and a
//     tie between two codes is no code. A badge with no number (`POR` off
//     "Pokémon ex rule") is never voted on: frames that read no pair cast no
//     vote at all.
//  4. Nothing else is touched. The name stays the capture's (re-reads read the
//     strip band only), and so do `pass`, `bodyLines` and `ms`.
//
// PURE. The device (`scan/ui/stripReread.ts`) and the offline bench
// (`scripts/scan-bench/video/strip_vote.ts`) call this function, not a copy.

import type { OcrFields } from './fields'
import type { OcrRead } from './pipeline'

/** Frames that must read the same pair before it is believed. */
export const STRIP_AGREE_MIN = 2

/** What one re-read contributes: the strip band's fields, no name. */
export type StripFields = Pick<OcrFields, 'number' | 'denominator' | 'setCode' | 'badgeText' | 'numberBare'>

/** How the vote went, for telemetry. Present on a combined read only when
 *  re-reads were asked for. */
export interface StripVote {
  /** Re-read frames that reported (a failed read counts as a frame that read nothing). */
  frames: number
  /** Frames whose pair is the agreed one (0 when there is none). */
  votes: number
  /** Distinct pairs the frames read. More than one means they disagreed. */
  pairs: number
  /** Whether the agreed pair was written into the read. */
  used: boolean
  /** The agreed key's kind: a printed pair, or a bare number of a set that
   *  prints no denominator (2026-12-05). Absent when nothing was agreed. */
  keyKind?: 'pair' | 'bare'
  /** The agreed pair replaced a DIFFERENT pair the capture read itself
   *  (proposed; the resolve leg's consistency check may still reject it). */
  overrode?: true
  /** The proposed override was taken back: the card its pair resolves to is not
   *  the one the read name or the picture point at. */
  rejected?: 'inconsistent'
}

/** A read after the vote. `overridden` is the capture's own read, present only
 *  while an override is proposed (rule 1), so the resolve leg can go back to it. */
export type VotedRead = OcrRead & { stripVote?: StripVote; overridden?: OcrRead }

/**
 * RULE 2b — a re-read pair must look PRINTED: the number zero-padded to the
 * denominator's width (`082/086`, `035/159`, `044/103`), and not zero.
 *
 * Frames of one card share its blur, so they can agree on the same misread, and
 * on the bench they did: re-warps of one crop agreed on `03/159` (a dropped digit
 * of 035/159), `00/1` and `17/13`. Every right pair on the real-crop bench (32 of
 * 32) is three digits over three, and four of the five wrong pairs the shipped
 * single read makes are not. A strip that prints its number unpadded (older
 * sets) simply gets no help from the re-read; the capture's own read is not
 * held to this.
 */
export function looksPrinted(f: Pick<OcrFields, 'number' | 'denominator'> & Partial<Pick<OcrFields, 'setCode' | 'numberBare'>>): boolean {
  if (isBare(f)) return true
  if (!f.number || !f.denominator) return false
  if (f.number.length !== f.denominator.length || f.denominator.length < 2) return false
  return Number.parseInt(f.number, 10) > 0
}

/**
 * A BARE KEY (2026-12-05): a set that prints no denominator, its exact code and
 * three digits, as `fields.readBareNumber` reads it (`MEE`, `004`). It competes
 * in the same tally as the pairs: a card prints one or the other.
 */
function isBare(f: Partial<Pick<OcrFields, 'number' | 'denominator' | 'setCode' | 'numberBare'>> | null | undefined): boolean {
  return !!f?.numberBare && !f.denominator && !!f.setCode && /^[0-9]{3}$/.test(f.number ?? '') && f.number !== '000'
}

/** A read as a comparison key: `p:82/86` for a pair (`082/086` and `82/086`
 *  are one printing), `b:MEE:004` for a bare number. */
function pairKey(f: (Pick<OcrFields, 'number' | 'denominator'> & Partial<Pick<OcrFields, 'setCode' | 'numberBare'>>) | null | undefined): string | null {
  if (isBare(f)) return `b:${f!.setCode}:${f!.number}`
  if (!f?.number || !f.denominator || !looksPrinted(f)) return null
  const n = Number.parseInt(f.number, 10)
  const d = Number.parseInt(f.denominator, 10)
  if (!Number.isFinite(n) || !Number.isFinite(d)) return null
  return `p:${n}/${d}`
}

/** Does a frame's read say the same as the capture's own number (and its
 *  denominator, when the capture read one)? */
export function agreesWithCapture(
  capture: Pick<OcrFields, 'number' | 'denominator'> & Partial<Pick<OcrFields, 'setCode' | 'numberBare'>>,
  f: (Pick<OcrFields, 'number' | 'denominator'> & Partial<Pick<OcrFields, 'setCode' | 'numberBare'>>) | null | undefined,
): boolean {
  if (!capture.number || !f?.number) return false
  // A bare read agrees only with the same bare key: same code, same number.
  if (capture.numberBare) return isBare(f) && f.setCode === capture.setCode && f.number === capture.number
  if (Number.parseInt(f.number, 10) !== Number.parseInt(capture.number, 10)) return false
  if (!capture.denominator) return true
  return !!f.denominator && Number.parseInt(f.denominator, 10) === Number.parseInt(capture.denominator, 10)
}

/** The majority of `values`, or null on a tie or when there are none. */
function majority(values: readonly string[]): string | null {
  const counts = new Map<string, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best: string | null = null
  let bestN = 0
  let tie = false
  for (const [v, n] of counts) {
    if (n > bestN) {
      best = v
      bestN = n
      tie = false
    } else if (n === bestN) tie = true
  }
  return tie ? null : best
}

/** The agreed key among the re-reads, under rule 2, or null. */
export function voteStrip(reads: readonly (StripFields | null)[]): {
  fields: StripFields | null
  votes: number
  pairs: number
} {
  const byKey = new Map<string, StripFields[]>()
  for (const r of reads) {
    const k = pairKey(r)
    if (!k || !r) continue
    const list = byKey.get(k)
    if (list) list.push(r)
    else byKey.set(k, [r])
  }
  const ranked = [...byKey.values()].sort((a, b) => b.length - a.length)
  const top = ranked[0]
  const pairs = ranked.length
  if (!top || top.length < STRIP_AGREE_MIN || (ranked[1] && ranked[1].length === top.length)) {
    return { fields: null, votes: 0, pairs }
  }
  // The printed form: the commonest spelling, the longest (zero-padded) on a tie
  // — `082` is how the card prints it and what the endpoint matches.
  const spell = (pick: (f: StripFields) => string): string => {
    const counts = new Map<string, number>()
    for (const f of top) counts.set(pick(f), (counts.get(pick(f)) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]![0]
  }
  const number = spell((f) => f.number!)
  if (isBare(top[0])) {
    // The key IS the code and the number: every vote spelled them the same.
    return { fields: { number, denominator: null, setCode: top[0]!.setCode, numberBare: true }, votes: top.length, pairs }
  }
  const denominator = spell((f) => f.denominator!)
  const setCode = majority(top.flatMap((f) => (f.setCode ? [f.setCode] : [])))
  const badgeText = setCode ? null : majority(top.flatMap((f) => (f.badgeText ? [f.badgeText] : [])))
  const fields: StripFields = badgeText ? { number, denominator, setCode, badgeText } : { number, denominator, setCode }
  return { fields, votes: top.length, pairs }
}

/**
 * The capture's read after the vote. Where the capture read no number, the
 * agreed key is filled in. Where it read one, an agreed DIFFERENT pair that
 * outvotes it is proposed in its place, with the capture's read kept as
 * `overridden` (rule 1). Returns the capture's read unchanged when there is
 * nothing to add, and null only when there was no read and no agreement.
 */
export function combineStripReads(capture: OcrRead | null, rereads: readonly (StripFields | null)[]): VotedRead | null {
  if (!rereads.length) return capture
  const { fields, votes, pairs } = voteStrip(rereads)
  const vote: StripVote = { frames: rereads.length, votes, pairs, used: false, ...(fields ? { keyKind: fields.numberBare ? 'bare' : 'pair' } : {}) }
  if (capture?.number) {
    if (!fields || agreesWithCapture(capture, fields)) return { ...capture, stripVote: vote }
    const captureVotes = 1 + rereads.filter((r) => agreesWithCapture(capture, r)).length
    if (votes <= captureVotes) return { ...capture, stripVote: vote }
    return { ...withKey(capture, fields), stripVote: { ...vote, used: true, overrode: true }, overridden: capture }
  }
  if (!fields) return capture ? { ...capture, stripVote: vote } : null
  const base: OcrRead = capture ?? { name: null, number: null, denominator: null, setCode: null, pass: 'roi', ms: 0 }
  return { ...withKey(base, fields), stripVote: { ...vote, used: true } }
}

/** `base` with the agreed key in place of its own. Its own badge text belonged
 *  to no number (or to the pair being replaced) and is dropped; the agreed key
 *  brings its own. */
function withKey(base: OcrRead, fields: StripFields): OcrRead {
  const { badgeText: _dropped, numberBare: _bare, ...rest } = base
  void _dropped
  void _bare
  return {
    ...rest,
    number: fields.number,
    denominator: fields.denominator,
    setCode: fields.setCode,
    ...(fields.badgeText ? { badgeText: fields.badgeText } : {}),
    ...(fields.numberBare ? { numberBare: true as const } : {}),
  }
}

/**
 * Can more frames still change what `combineStripReads` returns? True ("settled")
 * once they cannot: the re-reader stops reading there. `remaining` is how many
 * more frames could still report.
 */
export function stripVoteSettled(capture: OcrRead | null, reads: readonly (StripFields | null)[], remaining: number): boolean {
  const counts = new Map<string, number>()
  let captureVotes = 1
  for (const r of reads) {
    if (capture?.number && agreesWithCapture(capture, r)) {
      captureVotes++
      continue
    }
    const k = pairKey(r)
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const [best = 0, runnerUp = 0] = [...counts.values()].sort((a, b) => b - a)
  // What a pair must reach to be believed: STRIP_AGREE_MIN, and past the
  // capture's own votes when the capture read a pair.
  const need = capture?.number ? Math.max(STRIP_AGREE_MIN, captureVotes + 1) : STRIP_AGREE_MIN
  const rival = capture?.number ? Math.max(runnerUp, captureVotes) : runnerUp
  if (best >= need && best > runnerUp) return best - rival > remaining
  return Math.max(best, 0) + remaining < need
}
