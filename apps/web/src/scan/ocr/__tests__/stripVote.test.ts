// Run: node --import tsx --test src/scan/ocr/__tests__/stripVote.test.ts
//
// THE STRIP VOTE'S RULES (stripVote.ts header), one test each: the capture's own
// pair is never weakened, one frame alone is never believed, a tie is no
// answer, the badge rides on the agreed pair, and a badge with no number never
// votes.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { OcrRead } from '../pipeline'
import { combineStripReads, looksPrinted, STRIP_AGREE_MIN, stripVoteSettled, voteStrip, type StripFields } from '../stripVote'

const read = (over: Partial<OcrRead> = {}): OcrRead => ({
  name: 'Energy Retrieval',
  number: null,
  denominator: null,
  setCode: null,
  pass: 'roi',
  ms: 1200,
  ...over,
})
const strip = (number: string | null, denominator: string | null, setCode: string | null = null, badgeText?: string): StripFields =>
  badgeText ? { number, denominator, setCode, badgeText } : { number, denominator, setCode }

describe('voteStrip', () => {
  it('needs STRIP_AGREE_MIN frames on the same pair', () => {
    assert.equal(STRIP_AGREE_MIN, 2)
    assert.equal(voteStrip([strip('082', '086', 'WHT')]).fields, null)
    assert.deepEqual(voteStrip([strip('082', '086', 'WHT'), null, strip('082', '086', 'WHT')]).fields, strip('082', '086', 'WHT'))
  })

  it('an unpadded 82/086 (the shape of a dropped digit) casts no vote beside 082/086', () => {
    assert.equal(voteStrip([strip('82', '086'), strip('082', '086')]).fields, null)
    assert.equal(voteStrip([strip('82', '086'), strip('082', '086'), strip('082', '086')]).votes, 2)
  })

  it('a tie between two pairs is no answer', () => {
    const v = voteStrip([strip('082', '086'), strip('082', '086'), strip('083', '086'), strip('083', '086')])
    assert.equal(v.fields, null)
    assert.equal(v.pairs, 2)
  })

  it('a majority wins over a one-off misread', () => {
    const v = voteStrip([strip('082', '086'), strip('062', '086'), strip('082', '086')])
    assert.deepEqual(v.fields, strip('082', '086', null))
    assert.equal(v.votes, 2)
  })

  it('the same number over two denominators is two pairs', () => {
    assert.equal(voteStrip([strip('082', '086'), strip('082', '088')]).fields, null)
  })

  it('takes the set code only from frames on the agreed pair, by majority', () => {
    const v = voteStrip([strip('082', '086', 'WHT'), strip('082', '086', null), strip('017', '086', 'BLK')])
    assert.equal(v.fields?.setCode, 'WHT')
    const tie = voteStrip([strip('082', '086', 'WHT'), strip('082', '086', 'BLK')])
    assert.equal(tie.fields?.number, '082')
    assert.equal(tie.fields?.setCode, null, 'two codes, one vote each: no code')
  })

  it('never votes a badge that came with no number (POR off "Pokémon ex rule")', () => {
    assert.equal(voteStrip([strip(null, null, null, 'POR'), strip(null, null, null, 'POR')]).fields, null)
  })

  it('rule 2b: frames agreeing on a pair that does not look printed cast no vote (the bench\'s 03/159, 00/1, 17/13)', () => {
    assert.equal(looksPrinted({ number: '082', denominator: '086' }), true)
    assert.equal(looksPrinted({ number: '03', denominator: '159' }), false)
    assert.equal(looksPrinted({ number: '00', denominator: '01' }), false)
    assert.equal(looksPrinted({ number: '17', denominator: '13' }), true, 'width alone cannot catch every misread')
    assert.equal(looksPrinted({ number: '7', denominator: '1' }), false)
    assert.equal(voteStrip([strip('03', '159'), strip('03', '159'), strip('03', '159')]).fields, null)
    assert.equal(voteStrip([strip('00', '1'), strip('00', '1')]).fields, null)
  })

  it('carries raw badge text only when no code was agreed', () => {
    const v = voteStrip([strip('018', '094', null, 'PL'), strip('018', '094', null, 'PL')])
    assert.equal(v.fields?.badgeText, 'PL')
  })
})

describe('combineStripReads', () => {
  it('rule 1: frames that agree with the capture pair change nothing', () => {
    const r = read({ number: '082', denominator: '086', setCode: 'WHT' })
    const v = combineStripReads(r, [strip('082', '086', 'BLK'), strip('082', '086', 'BLK')])
    assert.equal(v?.number, '082')
    assert.equal(v?.setCode, 'WHT', 'the capture read is kept as it is')
    assert.equal(v?.overridden, undefined)
  })

  it('rule 1: two frames outvoting the capture pair PROPOSE an override, keeping the capture read', () => {
    const r = read({ number: '028', denominator: '086', setCode: null, badgeText: 'XX' })
    const v = combineStripReads(r, [strip('082', '086', 'WHT'), strip('082', '086', 'WHT')])
    assert.equal(v?.number, '082')
    assert.equal(v?.setCode, 'WHT')
    assert.equal(v?.badgeText, undefined)
    assert.equal(v?.name, 'Energy Retrieval')
    assert.equal(v?.overridden, r)
    assert.equal(v?.stripVote?.overrode, true)
  })

  it('rule 1: the capture counts as one vote — a tie with it is no override', () => {
    const r = read({ number: '028', denominator: '086' })
    // 082 ×2 against 028 = capture + one frame: 2 vs 2.
    const v = combineStripReads(r, [strip('082', '086'), strip('082', '086'), strip('028', '086')])
    assert.equal(v?.number, '028')
    assert.equal(v?.overridden, undefined)
    // 082 ×3 against 2: it outvotes.
    assert.equal(combineStripReads(r, [strip('082', '086'), strip('082', '086'), strip('082', '086'), strip('028', '086')])?.number, '082')
  })

  it('rule 1: no majority among the frames is no override', () => {
    const r = read({ number: '028', denominator: '086' })
    const v = combineStripReads(r, [strip('082', '086'), strip('082', '086'), strip('083', '086'), strip('083', '086')])
    assert.equal(v?.number, '028')
    assert.equal(v?.overridden, undefined)
    assert.equal(v?.stripVote?.used, false)
  })

  it('rule 1: an override must look printed (rule 2b) — the capture pair need not', () => {
    const r = read({ number: '35', denominator: '159' })
    assert.equal(combineStripReads(r, [strip('03', '159'), strip('03', '159'), strip('03', '159')])?.number, '35')
  })

  it('fills an agreed pair into a capture read that had only the name', () => {
    const v = combineStripReads(read(), [strip('082', '086', 'WHT'), strip('082', '086', 'WHT')])
    assert.equal(v?.name, 'Energy Retrieval')
    assert.equal(v?.number, '082')
    assert.equal(v?.denominator, '086')
    assert.equal(v?.setCode, 'WHT')
    assert.equal(v?.pass, 'roi')
    assert.deepEqual(v?.stripVote, { frames: 2, votes: 2, pairs: 1, used: true, keyKind: 'pair' })
  })

  it('leaves the read unchanged (but records the vote) when the frames do not agree', () => {
    const v = combineStripReads(read(), [strip('082', '086'), strip('062', '086')])
    assert.equal(v?.number, null)
    assert.equal(v?.stripVote?.used, false)
    assert.equal(v?.stripVote?.pairs, 2)
  })

  it('drops the capture read\'s orphan badge text when an agreed pair brings its own', () => {
    const v = combineStripReads(read({ badgeText: 'XX' }), [strip('082', '086', 'WHT'), strip('082', '086', 'WHT')])
    assert.equal(v?.badgeText, undefined)
    assert.equal(v?.setCode, 'WHT')
  })

  it('no capture read: an agreed pair still makes a read, and no agreement makes none', () => {
    const v = combineStripReads(null, [strip('082', '086'), strip('082', '086')])
    assert.equal(v?.name, null)
    assert.equal(v?.number, '082')
    assert.equal(combineStripReads(null, [strip('082', '086')]), null)
  })

  it('stripVoteSettled: a capture pair settles once no rival can outvote it', () => {
    const own = read({ number: '082', denominator: '086' })
    assert.equal(stripVoteSettled(own, [], 4), false, '4 frames could still outvote 1')
    assert.equal(stripVoteSettled(own, [strip('082', '086')], 3), false, '3 rivals could beat 2')
    assert.equal(stripVoteSettled(own, [strip('082', '086'), strip('082', '086')], 2), true)
    assert.equal(stripVoteSettled(own, [strip('083', '086'), strip('083', '086')], 0), true, 'override, nothing left to take it back')
    assert.equal(stripVoteSettled(own, [strip('083', '086'), strip('083', '086')], 1), false)
  })

  it('no re-reads: the capture read, untouched', () => {
    const r = read()
    assert.equal(combineStripReads(r, []), r)
  })
})

// 2026-12-05 (WI-6c): a bare number (`MEE` `004`, a set that prints no
// denominator) is a key the frames can vote on, in the same tally as pairs.
describe('bare keys in the vote', () => {
  const bare = (setCode: string, number: string): StripFields => ({ number, denominator: null, setCode, numberBare: true })
  it('looksPrinted accepts a bare key, and not a bare number with no code', () => {
    assert.equal(looksPrinted(bare('MEE', '004')), true)
    assert.equal(looksPrinted({ number: '004', denominator: null }), false)
    assert.equal(looksPrinted(bare('MEE', '000')), false)
  })
  it('two frames agreeing on a bare key fill it', () => {
    const v = combineStripReads(read({ number: null, denominator: null }), [bare('MEE', '004'), bare('MEE', '004'), null])
    assert.equal(v?.number, '004')
    assert.equal(v?.setCode, 'MEE')
    assert.equal(v?.denominator, null)
    assert.equal(v?.numberBare, true)
    assert.equal(v?.stripVote?.keyKind, 'bare')
    assert.equal(v?.stripVote?.used, true)
  })
  it('one frame does not', () => {
    const v = combineStripReads(read({ number: null, denominator: null }), [bare('MEE', '004'), null, null])
    assert.equal(v?.number, null)
  })
  it('a bare key and a pair tied: no answer', () => {
    assert.equal(voteStrip([bare('MEE', '004'), bare('MEE', '004'), strip('004', '198', 'SVI'), strip('004', '198', 'SVI')]).fields, null)
  })
  it('a different code is a different key', () => {
    assert.equal(voteStrip([bare('MEE', '004'), bare('SVE', '004')]).fields, null)
  })
  it('a bare vote that outvotes the capture\'s own bare read is proposed as an override (the guard decides)', () => {
    const cap = read({ number: '009', denominator: null, setCode: 'MEE', numberBare: true })
    const v = combineStripReads(cap, [bare('MEE', '001'), bare('MEE', '001'), bare('MEE', '001')])
    assert.equal(v?.number, '001')
    assert.equal(v?.stripVote?.overrode, true)
    assert.equal(v?.overridden?.number, '009')
  })
  it('frames that agree with the capture\'s bare read hold it, and the vote settles', () => {
    const cap = read({ number: '004', denominator: null, setCode: 'MEE', numberBare: true })
    const reads = [bare('MEE', '004'), bare('MEE', '004')]
    assert.equal(combineStripReads(cap, reads)?.number, '004')
    assert.equal(stripVoteSettled(cap, reads, 2), true)
  })
})
