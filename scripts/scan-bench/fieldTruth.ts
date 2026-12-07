// The printed key a ground-truth card carries, and whether a read got it — for
// scoring the OCR fields themselves (bench.ts, video/strip_vote.ts).
import { PRINTED_SETS } from '../../apps/web/src/scan/ocr/codes.js'
import type { OcrFields } from '../../apps/web/src/scan/ocr/fields.js'
import type { Catalog } from './data.js'

export interface PrintedKey {
  number: number
  /** The printed denominator (CROSSWALK's, else the set's printed count); null when the set prints none. */
  denominator: number | null
  /** The CROSSWALK code of the set, when it has one. */
  code: string | null
}

const BY_SET = new Map(PRINTED_SETS.map((s) => [s.setId, s]))

export function printedKey(cat: Catalog, cardId: string): PrintedKey | null {
  const c = cat.byId.get(cardId)
  if (!c) return null
  const n = Number.parseInt(c.number, 10)
  if (!Number.isFinite(n)) return null
  const printed = BY_SET.get(c.setId)
  const denominator = printed ? printed.denominator : (cat.setById.get(c.setId)?.printedCount ?? null)
  return { number: n, denominator, code: printed?.code ?? null }
}

export type Verdict = 'right' | 'wrong' | 'none'

/** The number pair: right when number AND denominator are some truth card's. */
export function pairVerdict(r: Pick<OcrFields, 'number' | 'denominator'> | null | undefined, truth: readonly PrintedKey[]): Verdict {
  if (!r?.number || !r.denominator) return 'none'
  const n = Number.parseInt(r.number, 10)
  const d = Number.parseInt(r.denominator, 10)
  return truth.some((k) => k.number === n && (k.denominator == null || k.denominator === d)) ? 'right' : 'wrong'
}

/** The set code. A truth whose set has no CROSSWALK code cannot score a code read right. */
export function codeVerdict(r: Pick<OcrFields, 'setCode'> | null | undefined, truth: readonly PrintedKey[]): Verdict {
  if (!r?.setCode) return 'none'
  return truth.some((k) => k.code === r.setCode) ? 'right' : 'wrong'
}

/**
 * The BARE number (2026-12-05, `fields.readBareNumber`): right when the code and
 * the number are some truth card's and that card's set prints no denominator.
 * 'wrong' on any other card is the false read the hard gate counts (must be 0).
 */
export function bareVerdict(
  r: (Pick<OcrFields, 'number' | 'setCode'> & { numberBare?: boolean }) | null | undefined,
  truth: readonly PrintedKey[],
): Verdict {
  if (!r?.numberBare || !r.number) return 'none'
  const n = Number.parseInt(r.number, 10)
  return truth.some((k) => k.denominator == null && k.code === r.setCode && k.number === n) ? 'right' : 'wrong'
}
