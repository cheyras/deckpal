// Run: node --import tsx --test src/scan/ocr/__tests__/stripVote.test.ts
//
// THE STRIP VOTE'S RULES (stripVote.ts header), one test each: the capture's own
// pair is never weakened, one frame alone is never believed, a tie is no
// answer, the badge rides on the agreed pair, and a badge with no number never
// votes.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { OcrRead } from '../pipeline'
import { combineStripReads, looksPrinted, STRIP_AGREE_MIN, voteStrip, type StripFields } from '../stripVote'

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
  it('rule 1: a capture read with its pair is returned as it is, whatever the frames say', () => {
    const r = read({ number: '082', denominator: '086', setCode: 'WHT' })
    assert.equal(combineStripReads(r, [strip('083', '086'), strip('083', '086')]), r)
  })

  it('fills an agreed pair into a capture read that had only the name', () => {
    const v = combineStripReads(read(), [strip('082', '086', 'WHT'), strip('082', '086', 'WHT')])
    assert.equal(v?.name, 'Energy Retrieval')
    assert.equal(v?.number, '082')
    assert.equal(v?.denominator, '086')
    assert.equal(v?.setCode, 'WHT')
    assert.equal(v?.pass, 'roi')
    assert.deepEqual(v?.stripVote, { frames: 2, votes: 2, pairs: 1, used: true })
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

  it('no re-reads: the capture read, untouched', () => {
    const r = read()
    assert.equal(combineStripReads(r, []), r)
  })
})
