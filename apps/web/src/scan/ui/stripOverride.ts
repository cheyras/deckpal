// THE STRIP OVERRIDE'S GUARD — when later frames outvote the number pair the
// capture read itself, the agreed pair replaces it only if the card that pair
// resolves to is the card the rest of the evidence already points at.
//
// Owner ruling 2026-12-05: "a strip vote may overrule the capture's own number
// read ... only if the agreed pair is consistent with the identity evidence
// already in hand (the read name and/or the picture/vector candidates point to
// the card that pair resolves to). If the agreed pair points to a different card
// than the name/picture, do not override; the row asks as today."
//
// So the proposed read (`VotedRead.overridden` set, `ocr/stripVote.ts` rule 1) is
// resolved first. It is kept when the ladder is SURE of one card and:
//
//   * the read name, when it is long enough to say anything (`normName`), is
//     that card's name — a readable name that names something else vetoes; or
//   * with no readable name, the card is among the picture's own candidates
//     (the phash top matches or the image vector's).
//
// Otherwise the capture's own read is resolved instead, exactly as it would have
// been without the re-reads. Both happen BEFORE the identity is decided, so the
// row still lands once.
//
// PURE but for the injected resolve: the device (Scan.tsx) and the bench
// (scripts/scan-bench/bench.ts) call this function, not a copy.

import type { ScanResolveResponse } from '../../lib/api'
import type { OcrRead } from '../ocr/pipeline'
import type { VotedRead } from '../ocr/stripVote'
import { resolvedIdentity } from './identity'
import { normName } from './repeat'

/** Does the card this resolve names agree with the name and the picture? */
export function overrideConsistent(
  resolved: ScanResolveResponse | null,
  read: Pick<OcrRead, 'name'> | null,
  picture: readonly { cardId: string }[],
): boolean {
  const top = resolvedIdentity(resolved)
  if (!top) return false
  const name = nameWords(read?.name)
  if (name) return name === nameWords(top.name)
  return picture.some((m) => m.cardId === top.cardId)
}

/** `normName` without number-only words: the name band often reads the HP with
 *  the name ("Herdier 90"), and a number is not part of what a name names. */
function nameWords(s: string | null | undefined): string | null {
  const n = normName(s)
  if (!n) return null
  return (
    n
      .split(' ')
      .filter((w) => !/^\d+$/.test(w))
      .join(' ') || null
  )
}

/**
 * Resolve a read after the strip vote. A proposed override is resolved first and
 * kept only when `overrideConsistent`; otherwise the capture's own read is
 * resolved and returned, its `stripVote` marked rejected.
 */
export async function resolveVoted<T>(
  read: VotedRead | null,
  resolve: (read: OcrRead | null) => Promise<T>,
  verdict: (result: T) => ScanResolveResponse | null,
  picture: readonly { cardId: string }[],
): Promise<{ read: VotedRead | null; result: T }> {
  const own = read?.overridden
  if (!read || !own) return { read, result: await resolve(read) }
  const { overridden: _own, ...proposed } = read
  void _own
  const first = await resolve(proposed)
  if (overrideConsistent(verdict(first), proposed, picture)) return { read: proposed, result: first }
  const back: VotedRead = { ...own, ...(read.stripVote ? { stripVote: { ...read.stripVote, used: false, rejected: 'inconsistent' as const } } : {}) }
  return { read: back, result: await resolve(back) }
}
