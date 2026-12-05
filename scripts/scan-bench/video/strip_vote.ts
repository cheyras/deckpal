#!/usr/bin/env node
/**
 * THE STRIP VOTE, MEASURED — does reading the strip off several frames of one
 * presented card find printed keys the capture crop alone does not, without
 * adding wrong ones?
 *
 *   node --import tsx scripts/scan-bench/video/replay.ts <ids> --rereads 16 --out ~/deckpal-data/video-bench/strip-vote
 *   node --import tsx scripts/scan-bench/video/strip_vote.ts [--run strip-vote] [--plans K:gap:window,...] [--emit <file>]
 *
 * For every fired capture of a video with ground truth (video-bench/gt), matched
 * to the card on screen BY TIME ALONE (score_video.py's rule; a capture inside
 * two appearances' own windows is skipped as ambiguous):
 *
 *   single   the device's read of the capture crop (`ocr.ts` readCard — the
 *            shipped two-band recipe, corner and escalation rungs included)
 *   frames   each re-read crop the replay wrote (`--rereads`), read the way the
 *            device re-reads them (`ocr.ts` readStrip — strip band only)
 *   voted    `combineStripReads(single, <the frames the device plan picks>)`:
 *            the shipped vote over the shipped frame plan (scan/ui/stripReread.ts
 *            `pickRereadFrames`), for the plan's defaults and any `--plans`.
 *
 * Scored per field against the catalogue: the number pair (number AND printed
 * denominator) and the set code (CROSSWALK code of the truth's set). RIGHT,
 * WRONG (a read that names something else) or NONE. WRONG is the number that
 * must not rise.
 *
 * `--emit` writes one row per capture ({ video, file, truth, single, voted })
 * for the identification bench (bench.ts --reads).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { OcrRead } from '../../../apps/web/src/scan/ocr/pipeline'
import { combineStripReads, type StripFields } from '../../../apps/web/src/scan/ocr/stripVote'
import { pickRereadFrames, REREAD_DEFAULTS, type RereadTuning } from '../../../apps/web/src/scan/ui/stripReread'
import { loadCatalog } from '../data'
import { codeVerdict, pairVerdict, printedKey, type PrintedKey } from '../fieldTruth'
import { readCard, readStrip } from '../ocr'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..', '..')
const DATA = process.env.DECKPAL_DATA ?? path.join(os.homedir(), 'deckpal-data')
const VB = path.join(DATA, 'video-bench')
const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const RUN = path.join(VB, arg('run', 'strip-vote')!)
const LEAD_S = 0.25
const LAG_S = 0.6

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
const ocrSourceHash = sha(
  ['pipeline', 'fields', 'escalate', 'db', 'ctc', 'raster', 'rois', 'codes']
    .map((f) => fs.readFileSync(path.join(REPO, 'apps/web/src/scan/ocr', `${f}.ts`), 'utf8'))
    .join('\n') + fs.readFileSync(path.join(HERE, '..', 'ocr.ts'), 'utf8'),
).slice(0, 12)
const CACHE = path.join(DATA, 'scan-bench', 'cache', 'ocr-video', ocrSourceHash)

/** Reads cached by (kind, crop bytes, OCR source). */
async function cachedRead(kind: 'card' | 'strip', file: string): Promise<OcrRead | null> {
  const bytes = fs.readFileSync(file)
  const f = path.join(CACHE, kind, `${sha(bytes)}.json`)
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'))
  let read: OcrRead | null = null
  try {
    read = kind === 'card' ? await readCard(bytes) : await readStrip(bytes)
  } catch (e) {
    console.warn('ocr failed:', (e as Error).message)
  }
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify(read))
  return read
}

// ── truth ────────────────────────────────────────────────────────────────────
const cat = loadCatalog()
type Key = PrintedKey
const keyOf = (cardId: string): Key | null => printedKey(cat, cardId)

// ── the captures ─────────────────────────────────────────────────────────────
interface Appearance {
  start: number
  end: number
  cardId?: string
  candidates?: string[]
}
interface Frame {
  file: string
  dtMs: number
  sharpness: number | null
}
interface Cap {
  video: string
  file: string
  t: number
  truth: string[]
  keys: Key[]
  frames: Frame[]
}

function loadCaptures(): { caps: Cap[]; ambiguous: number; stray: number } {
  const caps: Cap[] = []
  let ambiguous = 0
  let stray = 0
  for (const g of fs.readdirSync(path.join(VB, 'gt')).filter((f) => f.endsWith('.json'))) {
    const vid = g.replace(/\.json$/, '')
    const dir = path.join(RUN, vid)
    if (!fs.existsSync(path.join(dir, 'captures.jsonl'))) continue
    const gt = JSON.parse(fs.readFileSync(path.join(VB, 'gt', g), 'utf8')) as { window?: [number, number]; appearances: Appearance[] }
    const lines = (f: string) =>
      fs.existsSync(f)
        ? fs
            .readFileSync(f, 'utf8')
            .split('\n')
            .filter((l) => l.trim())
            .map((l) => JSON.parse(l))
        : []
    const fired = lines(path.join(dir, 'captures.jsonl')).filter((c: { suppressed: unknown }) => !c.suppressed)
    const rereads = lines(path.join(dir, 'rereads.jsonl')) as (Frame & { fire: string })[]
    for (const c of fired as { t: number; file: string }[]) {
      if (gt.window && (c.t < gt.window[0] - LEAD_S || c.t > gt.window[1] + LAG_S)) continue
      const apps = gt.appearances
      const idx = apps.map((a, i) => (a.start - LEAD_S <= c.t && c.t <= a.end + LAG_S ? i : -1)).filter((i) => i >= 0)
      if (!idx.length) {
        stray++
        continue
      }
      const own = idx.filter((i) => apps[i]!.start <= c.t && c.t <= apps[i]!.end)
      if (own.length > 1) {
        ambiguous++
        continue
      }
      const gap = (i: number) => {
        const a = apps[i]!
        return a.start <= c.t && c.t <= a.end ? 0 : Math.min(Math.abs(c.t - a.start), Math.abs(c.t - a.end))
      }
      const i = idx.sort((a, b) => gap(a) - gap(b))[0]!
      const a = apps[i]!
      const truth = [...new Set([...(a.cardId ? [a.cardId] : []), ...(a.candidates ?? [])])]
      const keys = truth.map(keyOf).filter((k): k is Key => k !== null)
      if (!keys.length) continue
      const frames = rereads.filter((r) => r.fire === c.file).map((r) => ({ file: r.file, dtMs: r.dtMs, sharpness: r.sharpness }))
      caps.push({ video: vid, file: c.file, t: c.t, truth, keys, frames })
    }
  }
  return { caps, ambiguous, stray }
}

// ── main ─────────────────────────────────────────────────────────────────────
const { caps, ambiguous, stray } = loadCaptures()
console.log(`${caps.length} captures with truth (${ambiguous} skipped: two cards on screen; ${stray} outside every appearance)`)
const single = new Map<string, OcrRead | null>()
const frameRead = new Map<string, OcrRead | null>()
let nFrames = 0
const stripMs: number[] = []
const cardMs: number[] = []
for (const c of caps) {
  const r = await cachedRead('card', path.join(RUN, c.video, c.file))
  single.set(`${c.video}/${c.file}`, r)
  if (r) cardMs.push(r.ms)
  for (const f of c.frames) {
    const fr = await cachedRead('strip', path.join(RUN, c.video, f.file))
    frameRead.set(`${c.video}/${f.file}`, fr)
    if (fr) stripMs.push(fr.ms)
    nFrames++
  }
  process.stdout.write('.')
}
process.stdout.write('\n')
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : NaN)
console.log(`OCR wall (node, 1 thread): capture read median ${median(cardMs).toFixed(0)} ms; strip re-read median ${median(stripMs).toFixed(0)} ms over ${nFrames} frames`)

function tally(): Record<'right' | 'wrong' | 'none', number> {
  return { right: 0, wrong: 0, none: 0 }
}
// Per-frame accuracy of a re-read alone: what one frame's word is worth.
function perFrame(): void {
  const pair = tally()
  const code = tally()
  for (const c of caps)
    for (const f of c.frames) {
      const r = frameRead.get(`${c.video}/${f.file}`)
      pair[pairVerdict(r, c.keys)]++
      code[codeVerdict(r, c.keys)]++
    }
  console.log(`\nper re-read frame (${nFrames}): pair right ${pair.right} wrong ${pair.wrong} | code right ${code.right} wrong ${code.wrong}`)
}
perFrame()

function parsePlan(s: string): RereadTuning {
  const [k, gap, win, floor] = s.split(':').map(Number)
  return { ...REREAD_DEFAULTS, maxFrames: k!, minGapMs: gap!, windowMs: win!, ...(floor != null && Number.isFinite(floor) ? { minSharpness: floor } : {}) }
}
const plans: { label: string; t: RereadTuning }[] = [
  { label: 'default', t: REREAD_DEFAULTS },
  ...(arg('plans')?.split(',') ?? []).map((s) => ({ label: s, t: parsePlan(s) })),
]
const emit: unknown[] = []
function fmt(t: ReturnType<typeof tally>): string {
  return `right ${String(t.right).padStart(3)}  wrong ${String(t.wrong).padStart(2)}  none ${String(t.none).padStart(3)}`
}
function singleTally(): void {
  const pair = tally()
  const code = tally()
  for (const c of caps) {
    const r = single.get(`${c.video}/${c.file}`)
    pair[pairVerdict(r, c.keys)]++
    code[codeVerdict(r, c.keys)]++
  }
  console.log(`\nsingle (capture crop)        pair ${fmt(pair)} | code ${fmt(code)}`)
}
singleTally()
for (const { label, t } of plans) {
  const pair = tally()
  const code = tally()
  let gained = 0
  let asked = 0
  // Overrides of the capture's own pair the vote PROPOSED, scored before the
  // consistency guard (stripOverride.ts needs the resolve ladder, which this
  // replay does not run): an upper bound on what the guard could let through.
  const over = { proposed: 0, right: 0, wrong: 0, wasRight: 0 }
  let framesUsed = 0
  const gains: string[] = []
  for (const c of caps) {
    const s = single.get(`${c.video}/${c.file}`) ?? null
    const picked = pickRereadFrames(c.frames, t)
    if (!s?.number) asked++
    const reads = picked.map((f) => frameRead.get(`${c.video}/${f.file}`) ?? null)
    framesUsed += reads.length
    const v = combineStripReads(s, reads as (StripFields | null)[])
    const pv = pairVerdict(v, c.keys)
    if (v?.overridden) {
      over.proposed++
      if (pv === 'right') over.right++
      if (pv === 'wrong') over.wrong++
      if (pairVerdict(s, c.keys) === 'right') over.wasRight++
    }
    pair[pv]++
    code[codeVerdict(v, c.keys)]++
    if (!s?.number && v?.number) {
      gained++
      gains.push(`${c.video} ${c.file} ${v.number}/${v.denominator} ${v.setCode ?? '-'} (${pv}; truth ${c.truth.join('|')})`)
    }
    if (label === 'default') emit.push({ video: c.video, file: c.file, truth: c.truth, single: s, voted: v })
  }
  // Do later frames exist at all? Captures whose plan found 0 / 1 / 2+ frames.
  const avail = [0, 0, 0]
  for (const c of caps) avail[Math.min(2, pickRereadFrames(c.frames, t).length)]!++
  console.log(
    `voted ${label.padEnd(22)} pair ${fmt(pair)} | code ${fmt(code)} | ${gained} pairs gained over ${asked} captures that read none, ${framesUsed} frames read` +
      ` | plan found 0/1/2+ frames on ${avail.join('/')} captures` +
      ` | overrides proposed ${over.proposed} (now right ${over.right}, wrong ${over.wrong}; capture was right on ${over.wasRight})`,
  )
  if (process.argv.includes('--show')) for (const g of gains) console.log(`    ${g}`)
}
const out = arg('emit')
if (out) {
  fs.writeFileSync(out, emit.map((e) => JSON.stringify(e)).join('\n') + '\n')
  console.log(`-> ${out}`)
}
