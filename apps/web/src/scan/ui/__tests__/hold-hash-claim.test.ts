// Run: node --import tsx --test src/scan/ui/__tests__/hold-hash-claim.test.ts
//
// HOLD_HASH_CLAIM (identity.ts), both settings, through the shipping reducer.
//
// The case is #416's: a blurred Joltik hashed 5 bits from Raticate with a clear
// tie margin, so the hash named Raticate before the vector and the read (both
// Joltik) were in. Off, the capture settles on Raticate at once and the row is
// corrected later (`narrowedIdentity`). On, the claim is held and the capture
// settles once, on the name the late correction would have left.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ScanMatch, ScanResolveResponse, ScanResponse } from '../../../lib/api'
import {
  HOLD_HASH_CLAIM,
  identityOutcome,
  identityRecord,
  initialIdentity,
  reduceIdentity,
  reduceIdentityWith,
  resolvedIdentity,
  type IdentityEvent,
  type IdentityState,
} from '../identity'
import { TIE_MARGIN } from '../tieGate'

function match(cardId: string, name: string, distance: number): ScanMatch {
  return {
    cardId,
    name,
    number: cardId.split('-')[1]!,
    setId: cardId.split('-')[0]!,
    setName: 'Set',
    rarity: 'Common',
    images: { low: `${cardId}.low`, high: `${cardId}.high` },
    distance,
    confidence: 1 - distance / 64,
  }
}
const scanRes = (matches: ScanMatch[]): ScanResponse => ({
  query: { algo: 'dhash', hash: 'abc' },
  matched: true,
  threshold: 12,
  indexSize: 20_451,
  matches,
})
/** The hash names Raticate, clear of the tie gate. */
const RATICATE = scanRes([match('sv03.5-020', 'Raticate', 5), match('sv08-001', 'Other', 5 + TIE_MARGIN)])

function resolveTo(cardId: string, name: string, over: Partial<ScanResolveResponse> = {}): ScanResolveResponse {
  return {
    matched: true,
    confident: true,
    resolvedBy: 'corroborated',
    matches: [{ ...match(cardId, name, 0), distance: null, confidence: null, similarity: 0.93 }],
    ...over,
  }
}
const JOLTIK = resolveTo('sv08-060', 'Joltik')
const UNSURE = resolveTo('sv08-060', 'Joltik', { confident: false, resolvedBy: 'vector' })

const run = (events: IdentityEvent[], holdHashClaim: boolean): IdentityState[] => {
  const states: IdentityState[] = []
  let s = initialIdentity()
  for (const e of events) {
    s = reduceIdentityWith({ holdHashClaim })(s, e)
    states.push(s)
  }
  return states
}

/**
 * What today's ROW ends on: the settled name, then the late correction against
 * the resolve. `ocrNarrow.narrowedIdentity`'s rule on an untouched row (it
 * imports the API client, which plain node cannot load): the ladder's confident
 * top replaces the row's card when it is a different one.
 */
function finalRowCard(s: IdentityState, resolved: ScanResolveResponse | null): string | null {
  if (!s.match) return null
  return resolvedIdentity(resolved)?.cardId ?? s.match.cardId
}

describe('HOLD_HASH_CLAIM', () => {
  it('the shipping reducer follows the constant (shipped OFF on 2026-12-05, pending the owner)', () => {
    const s = reduceIdentity(initialIdentity(), { type: 'phash', res: RATICATE })
    if (HOLD_HASH_CLAIM) {
      assert.equal(s.phase, 'pending')
      assert.equal(s.heldClaim?.cardId, 'sv03.5-020')
    } else {
      // Off: a clear hash claim settles at once, as it always has.
      assert.equal(s.phase, 'confident')
      assert.equal(s.heldClaim, null)
    }
  })

  describe('off (today)', () => {
    it('names the hash card at once; the late correction swaps the row afterwards', () => {
      const [afterHash, , afterResolve] = run(
        [{ type: 'phash', res: RATICATE }, { type: 'read', read: null }, { type: 'resolve', resolved: JOLTIK }],
        false,
      )
      // On screen with the wrong name from here...
      assert.equal(afterHash!.phase, 'confident')
      assert.equal(afterHash!.match?.name, 'Raticate')
      // ...the machine is terminal, so the resolve does not move it...
      assert.equal(afterResolve!.match?.name, 'Raticate')
      // ...and the row is corrected in place.
      assert.equal(finalRowCard(afterResolve!, JOLTIK), 'sv08-060')
    })
  })

  describe('on', () => {
    it('holds the claim: pending, no name, until the resolve leg reports', () => {
      const [afterHash, afterRead] = run([{ type: 'phash', res: RATICATE }, { type: 'read', read: null }], true)
      assert.equal(afterHash!.phase, 'pending')
      assert.equal(afterHash!.match, null)
      assert.equal(afterHash!.heldClaim?.name, 'Raticate')
      assert.equal(afterRead!.phase, 'pending')
      assert.equal(identityOutcome(afterRead!), null, 'nothing to record while held')
    })

    it('a confident DIFFERENT card from the ladder wins: the wrong name is never shown', () => {
      const s = run([{ type: 'phash', res: RATICATE }, { type: 'resolve', resolved: JOLTIK }], true).at(-1)!
      assert.equal(s.phase, 'confident')
      assert.equal(s.by, 'printing')
      assert.equal(s.match?.name, 'Joltik')
      assert.equal(identityOutcome(s), 'confident-resolve')
      const rec = identityRecord(s, 3_000)!.identity as Record<string, unknown>
      assert.equal(rec.hashClaim, 'sv03.5-020', 'the overruled hash claim is on the record')
      assert.equal(rec.cardId, 'sv08-060')
    })

    it('a ladder that AGREES keeps the hash identity and meter', () => {
      const agree = resolveTo('sv03.5-020', 'Raticate')
      const s = run([{ type: 'phash', res: RATICATE }, { type: 'resolve', resolved: agree }], true).at(-1)!
      assert.equal(s.phase, 'confident')
      assert.equal(s.by, 'phash')
      assert.equal(s.match?.distance, 5)
    })

    it('a resolve leg that names nothing releases the hash name (as today)', () => {
      for (const resolved of [null, UNSURE]) {
        const s = run([{ type: 'phash', res: RATICATE }, { type: 'resolve', resolved }], true).at(-1)!
        assert.equal(s.phase, 'confident')
        assert.equal(s.by, 'phash')
        assert.equal(s.match?.name, 'Raticate')
      }
    })

    it('the fuse asks instead of naming an unconfirmed hash claim', () => {
      const s = run([{ type: 'phash', res: RATICATE }, { type: 'backstop' }], true).at(-1)!
      assert.equal(s.phase, 'needs-you')
      assert.equal(s.backstopped, true)
      assert.equal(s.candidates[0]?.cardId, 'sv03.5-020', "the hash's card heads the picker")
      assert.equal(s.match, null)
    })

    it('a resolve that answered FIRST leaves nothing to hold for', () => {
      const s = run([{ type: 'resolve', resolved: UNSURE }, { type: 'phash', res: RATICATE }], true).at(-1)!
      assert.equal(s.phase, 'confident')
      assert.equal(s.by, 'phash')
      assert.equal(s.heldClaim, null)
    })

    it('the reader can still pick or retake while a claim is held', () => {
      const held = run([{ type: 'phash', res: RATICATE }], true)[0]!
      assert.equal(reduceIdentityWith({ holdHashClaim: true })(held, { type: 'retake' }).phase, 'discarded')
    })
  })

  it('both settings end on the same card for every resolve outcome (only the timing differs)', () => {
    const agree = resolveTo('sv03.5-020', 'Raticate')
    for (const resolved of [JOLTIK, agree, UNSURE, null]) {
      const events: IdentityEvent[] = [{ type: 'phash', res: RATICATE }, { type: 'resolve', resolved }]
      const off = run(events, false).at(-1)!
      const on = run(events, true).at(-1)!
      assert.equal(on.match?.cardId, finalRowCard(off, resolved), `resolve ${resolved?.matches[0]?.name ?? 'null'}`)
    }
  })
})
