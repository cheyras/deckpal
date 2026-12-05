/**
 * THE ENERGY ERA AUDIT (2026-12-05 scanner round, WI-5a): what each basic
 * energy printing's strip actually prints, read by the SHIPPING OCR
 * (`ocr.ts readCard`, the device's own pipeline) off the catalogue's
 * high-resolution art, then classed per set.
 *
 *   node --import tsx scripts/scan-bench/energy-eras.ts <art-high-dir> [--out scripts/scan-bench/energy-eras.data.json]
 *
 * `<art-high-dir>` holds `<cardId>.webp`, the deployed
 * `/deckpal/images/en/<serie>/<set>/<n>/high.webp` (never in git). Each art is
 * framed as a capture (5% grey margin, 480x670, JPEG q90) and read once.
 *
 * Classes (bench stratification only; NOTHING AT RUNTIME READS THIS FILE):
 *   A  set code + bare number, no denominator  (`MEE EN 004`)
 *   B  a number pair NNN/NNN
 *   C  no collector number found on any printing of the set
 * A card's class is its SET's: OCR misses single cards, the printing style is
 * per set. A set is A when a bare number was read on any of its cards (or its
 * printed-set-code row has `denominator: null`), else B when a pair was read on
 * any, else C. Spot-checked by eye afterwards; corrections go in `byEye`.
 */
import fs from 'node:fs'
import path from 'node:path'

import sharp from 'sharp'

import { loadCatalog } from './data.js'
import { readCard } from './ocr.js'

const artDir = process.argv[2]
if (!artDir) throw new Error('usage: energy-eras.ts <art-high-dir> [--out file]')
const outIdx = process.argv.indexOf('--out')
const OUT = outIdx > 0 ? process.argv[outIdx + 1]! : path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), 'energy-eras.data.json')

const families = JSON.parse(
  fs.readFileSync(new URL('../../apps/api/src/scan/data/art-families.json', import.meta.url), 'utf8'),
) as { energyTypes: Record<string, string[]> }
const printed = JSON.parse(
  fs.readFileSync(new URL('../../apps/api/src/scan/data/printed-set-code.json', import.meta.url), 'utf8'),
) as { codes: { code: string; setId: string; denominator: number | null }[] }
const bareSets = new Set(printed.codes.filter((c) => c.denominator === null).map((c) => c.setId))

const cat = loadCatalog()
const byId = new Map(cat.cards.map((c) => [c.cardId, c]))

async function asCapture(file: string): Promise<Buffer> {
  const img = sharp(file)
  const m = await img.metadata()
  const px = Math.round((m.width ?? 600) * 0.05)
  const py = Math.round((m.height ?? 825) * 0.05)
  return sharp(await img.extend({ top: py, bottom: py, left: px, right: px, background: { r: 128, g: 128, b: 128 } }).png().toBuffer())
    .resize(480, 670, { fit: 'fill', kernel: 'lanczos3' })
    .jpeg({ quality: 90 })
    .toBuffer()
}

interface CardRead {
  cardId: string
  type: string
  setId: string
  number: string
  read: { number: string | null; denominator: string | null; setCode: string | null; bare: boolean } | null
}

const cards: CardRead[] = []
for (const [type, ids] of Object.entries(families.energyTypes)) {
  for (const id of ids) {
    const c = byId.get(id)
    const file = path.join(artDir, `${id}.webp`)
    let read: CardRead['read'] = null
    if (fs.existsSync(file)) {
      const r = await readCard(await asCapture(file))
      read = { number: r.number ?? null, denominator: r.denominator ?? null, setCode: r.setCode ?? null, bare: !!r.numberBare }
    }
    cards.push({ cardId: id, type, setId: c?.setId ?? id.slice(0, id.lastIndexOf('-')), number: c?.number ?? '', read })
    process.stdout.write('.')
  }
}
process.stdout.write('\n')

const sets = new Map<string, CardRead[]>()
for (const c of cards) sets.set(c.setId, [...(sets.get(c.setId) ?? []), c])
const setClass: Record<string, { class: 'A' | 'B' | 'C'; cards: number; bareRead: number; pairRead: number; noneRead: number }> = {}
for (const [setId, cs] of sets) {
  const bareRead = cs.filter((c) => c.read?.bare).length
  const pairRead = cs.filter((c) => c.read?.number && c.read.denominator).length
  const noneRead = cs.length - bareRead - pairRead
  const cls = bareRead > 0 || bareSets.has(setId) ? 'A' : pairRead > 0 ? 'B' : 'C'
  setClass[setId] = { class: cls, cards: cs.length, bareRead, pairRead, noneRead }
}
const byClass = { A: 0, B: 0, C: 0 }
for (const c of cards) byClass[setClass[c.setId]!.class]++

const prior = fs.existsSync(OUT) ? (JSON.parse(fs.readFileSync(OUT, 'utf8')) as { byEye?: Record<string, string> }) : null
const eyeOf = (id: string, setId: string) => (prior?.byEye?.[id] ?? prior?.byEye?.[setId])?.[0] ?? null
const out = {
  as_of: new Date().toISOString().slice(0, 10),
  method:
    'shipping OCR (scripts/scan-bench/ocr.ts readCard) on the high.webp art framed as a 480x670 capture; class per set: A bare number read on any card or printed-set-code denominator null, B a pair read on any card, C neither',
  bareNumberSets: [...bareSets].sort(),
  counts: { cards: cards.length, sets: sets.size, ...byClass },
  sets: setClass,
  // A re-run keeps the by-eye corrections (energy-eras.data.json byEye / eye).
  byEye: prior?.byEye ?? ({} as Record<string, string>),
  cards: Object.fromEntries(cards.map((c) => [c.cardId, { class: setClass[c.setId]!.class, eye: eyeOf(c.cardId, c.setId), type: c.type, read: c.read }])),
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n')
console.log(`${cards.length} printings in ${sets.size} sets: A ${byClass.A}, B ${byClass.B}, C ${byClass.C} -> ${OUT}`)
for (const [s, v] of Object.entries(setClass).sort()) console.log(`  ${s.padEnd(14)} ${v.class}  cards ${v.cards}  bare ${v.bareRead}  pair ${v.pairRead}  none ${v.noneRead}`)
