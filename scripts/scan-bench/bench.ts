#!/usr/bin/env node
/**
 * THE SCAN-ID BENCHMARK — one capture at a time through the shipping
 * identification path, scored against ground truth.
 *
 *   node --import tsx scripts/scan-bench/bench.ts [--ocr off] [--fusion off]
 *        [--guard off] [--hold on] [--model-id <id>] [--vectors <embed tag>] [--datasets a,b] [--out <dir>] [--label <name>]
 *        [--strip-frames jitter:K:SIGMA | siblings:K]
 *
 * --strip-frames turns on the device's STRIP RE-READ (scan/ui/stripReread.ts):
 * when a capture's read found no number pair, K more frames of the same card
 * (`stripFrames.ts` says what stands in for them) are read strip-only and voted
 * on (`ocr/stripVote.ts` combineStripReads), exactly as the device does.
 *
 * --hold on scores the reducer with `HOLD_HASH_CLAIM` on (identity.ts). Either
 * way every row also records the HASH-FIRST picture: what the hash named before
 * the resolve leg was in (`hashClaim`), and whether that leg then confidently
 * named a different card (`overruled`) — the row today's late correction swaps
 * after a wrong name was on screen. The summary's "hash-first" line counts them.
 *
 * --model-id picks whose gate applies (default: the shipped EMBED_MODEL_ID) and
 * --vectors defaults to that model's precomputed vectors; a mismatched pair is refused.
 *
 * For each crop: dHash priors (`phash.ts`, the server's own hashing) → OCR
 * (`ocr.ts`, the device's own pipeline) → vector top-5 (precomputed by
 * `embed.py`) → `toResolveBody` → `resolveCard` (the server's ladder, over the
 * local catalogue port) → the client's identity reducer (`reduceIdentity`, with
 * its tie gate). What comes out is what the thumbnail would have done:
 * confident on a card, or needs-you with a candidate list.
 *
 * Headline numbers (cards = crops with a ground truth in the catalogue):
 *   AUTO-ID     confident AND right, over cards   — the number to raise
 *   WRONG       confident AND wrong, over confident answers — must stay tiny
 *   NEG-FALSE   confident on a non-card or a card back
 *   PICKER@5    truth among the first 5 candidates of a needs-you row
 *
 * Caches OCR reads per crop (keyed by the crop bytes and the OCR source hash)
 * under ~/deckpal-data/scan-bench/cache, so ladder experiments rerun in seconds.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import sharp from 'sharp'

import { artSiblings, energyTypeOf, HASH_NEIGHBOURS, hashMayNameAlone, printedTwinsOf, printingOpenFor, typeGroupOf, typeMatesOf } from '../../apps/api/src/scan/artFamilies.js'
import { resolveCard, type ResolveOutcome } from '../../apps/api/src/scan/resolve.js'
import type { ScanResolveResponse, ScanResponse } from '../../apps/web/src/lib/api.js'
import type { OcrRead } from '../../apps/web/src/scan/ocr/pipeline.js'
import {
  identityOutcome,
  initialIdentity,
  reduceIdentityWith,
  resolvedIdentity,
  type IdentityEvent,
  type IdentityState,
} from '../../apps/web/src/scan/ui/identity.js'
import { toResolveBody } from '../../apps/web/src/scan/ui/resolveFields.js'
import { combineStripReads, type StripFields } from '../../apps/web/src/scan/ocr/stripVote.js'
import { resolveVoted } from '../../apps/web/src/scan/ui/stripOverride.js'
import { pickRereadFrames, REREAD_DEFAULTS } from '../../apps/web/src/scan/ui/stripReread.js'
import { EMBED_K } from '../../apps/web/src/scan/ui/vectorEvidence.js'
import { EMBED_MODEL_ID } from '../../packages/matching/src/input-spec.js'
import { CONFIDENT_MAX } from './constants.js'
import { assertMirror, BENCH_DIR, listDatasets, loadCatalog, loadDataset, type BenchRow } from './data.js'
import { bareVerdict, codeVerdict, pairVerdict, printedKey, type Verdict } from './fieldTruth.js'
import { readCard, readStrip } from './ocr.js'
import { jitterFrames, parseStripFrames } from './stripFrames.js'
import { phashQuery } from './phash.js'
import { makePort } from './port.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const OCR_ON = arg('ocr', 'on') !== 'off'
const FUSION_ON = arg('fusion', 'on') !== 'off'
/** The printing guard (artFamilies.ts) — the shipping behaviour; `--guard off` replays without it. */
const GUARD_ON = arg('guard', 'on') !== 'off'
/** `HOLD_HASH_CLAIM` (identity.ts) for this run; off is the shipping default. */
const HOLD_ON = arg('hold', 'off') === 'on'
const reduceIdentity: (s: IdentityState, e: IdentityEvent) => IdentityState = reduceIdentityWith({ holdHashClaim: HOLD_ON })
// Which checkpoint's thresholds the ladder applies to these vectors (fuse.ts
// keys the gate by model id). Defaults to the shipped one.
const MODEL_ID = arg('model-id', EMBED_MODEL_ID)!
// The precomputed vectors (`embed.py`) each model id is scored on by default:
// the production pairing, fp32 gallery x int8 query, one capture at a time.
// A vector tag and a model id from different spaces would apply one model's
// thresholds to another's similarities, so a known mismatch is refused
// (Astra, review of #288).
const VECTORS_OF: Readonly<Record<string, string>> = {
  'clip-vit-b32-openai': 'vit_base_patch32_clip_224.openai',
  'deckpal-card-b32-v1': 'deckpal-card-b32-v1.fp32-q_deckpal-card-b32-v1.int8',
  'deckpal-card-b32-v2': 'deckpal-card-b32-v2.fp32-q_deckpal-card-b32-v2.int8',
}
const VECTORS: string =
  arg('vectors', VECTORS_OF[MODEL_ID]) ??
  ((): never => {
    throw new Error(`no default vectors for --model-id ${MODEL_ID}: pass --vectors <embed tag>`)
  })()
{
  const owner = Object.entries(VECTORS_OF).find(([, tag]) => VECTORS.startsWith(tag))?.[0]
  if (owner && owner !== MODEL_ID) {
    throw new Error(`--vectors ${VECTORS} are ${owner}'s, but --model-id is ${MODEL_ID}: the gate would be the wrong model's`)
  }
}
const LABEL = arg(
  'label',
  `ocr-${OCR_ON ? 'on' : 'off'}_fusion-${FUSION_ON ? 'on' : 'off'}_guard-${GUARD_ON ? 'on' : 'off'}${HOLD_ON ? '_hold-on' : ''}_${VECTORS}`,
)!
const OUT = arg('out', path.join(BENCH_DIR, 'runs'))!
const DATASETS = arg('datasets')?.split(',') ?? listDatasets()
const VECTOR_K = Number(arg('vector-k', String(EMBED_K))) // what the device asks for (vectorEvidence.ts EMBED_K)
// The dHash distance at or under which the priors may VETO a printed key
// (`priorsContradict`). Production passes router.ts CONFIDENT_MAX.
const PHASH_VETO = Number(arg('phash-veto', String(CONFIDENT_MAX)))
const STRIP_FRAMES = parseStripFrames(arg('strip-frames'))

assertMirror()
const cat = loadCatalog()
const port = makePort()
const CACHE = path.join(BENCH_DIR, 'cache')

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
const ocrSourceHash = sha(
  ['pipeline', 'fields', 'escalate', 'db', 'ctc', 'raster', 'rois', 'codes']
    .map((f) => fs.readFileSync(path.join(REPO, 'apps/web/src/scan/ocr', `${f}.ts`), 'utf8'))
    .join('\n') + fs.readFileSync(path.join(HERE, 'ocr.ts'), 'utf8'),
).slice(0, 12)

/** The capture as the device sends it: 480×670 JPEG q85. Full-res crops are
 *  re-encoded only if they are not already JPEG; 229×320 telemetry crops are
 *  upscaled, which OCR cannot recover from (the report marks those rows). */
async function asCapture(r: BenchRow): Promise<{ jpeg: Buffer; full: boolean }> {
  const src = r.cropFullPath ?? r.cropPath
  const meta = await sharp(src).metadata()
  const full = (meta.width ?? 0) >= 400
  const jpeg = await sharp(src).resize(480, 670, { fit: 'fill', kernel: 'lanczos3' }).jpeg({ quality: 85 }).toBuffer()
  return { jpeg, full }
}

async function ocrCached(jpeg: Buffer, kind: 'card' | 'strip' = 'card'): Promise<OcrRead | null> {
  const file = path.join(CACHE, kind === 'card' ? 'ocr' : 'ocr-strip', ocrSourceHash, `${sha(jpeg)}.json`)
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  let read: OcrRead | null = null
  try {
    read = kind === 'card' ? await readCard(jpeg) : await readStrip(jpeg)
  } catch (e) {
    console.warn('ocr failed:', (e as Error).message)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(read))
  return read
}

let vectorCache: Map<string, { cardId: string; similarity: number }[]> | null = null
function vectorsFor(rowId: string, full: boolean) {
  if (!vectorCache) {
    vectorCache = new Map()
    for (const tag of ['crop', 'full']) {
      const f = path.join(BENCH_DIR, 'embed', VECTORS, `topk-${tag}.json`)
      if (!fs.existsSync(f)) continue
      const j: Record<string, { cardId: string; similarity: number }[]> = JSON.parse(fs.readFileSync(f, 'utf8'))
      for (const [id, v] of Object.entries(j)) vectorCache.set(`${tag}:${id}`, v)
    }
  }
  return (vectorCache.get(`${full ? 'full' : 'crop'}:${rowId}`) ?? vectorCache.get(`crop:${rowId}`) ?? []).slice(0, VECTOR_K)
}

function scanResponse(matches: { cardId: string; distance: number }[], matched: boolean, printingOpen = false): ScanResponse {
  return {
    query: { algo: 'dhash8v3', hash: '' },
    matched,
    ...(printingOpen ? { printingOpen: true } : {}),
    threshold: CONFIDENT_MAX,
    indexSize: 0,
    matches: matches.map((m) => {
      const c = cat.byId.get(m.cardId)!
      return {
        cardId: m.cardId,
        name: c?.name ?? '',
        number: c?.number ?? '',
        setId: c?.setId ?? '',
        setName: cat.setById.get(c?.setId ?? '')?.name ?? '',
        rarity: c?.rarity ?? null,
        images: { low: '', high: '' },
        distance: m.distance,
        confidence: 1 - m.distance / 64,
      }
    }),
  } as unknown as ScanResponse
}

function toWire(o: ResolveOutcome): ScanResolveResponse {
  return {
    matched: o.matched,
    confident: o.confident,
    resolvedBy: o.resolvedBy,
    ...(o.printingOpen ? { printingOpen: true } : {}),
    ...(o.open ? { open: o.open } : {}),
    matches: o.matches.map((m) => ({
      cardId: m.cardId,
      name: m.name,
      number: m.number,
      setId: m.setId,
      setName: m.setName,
      rarity: m.rarity,
      images: { low: '', high: '' },
      distance: m.distance,
      confidence: m.distance == null ? null : 1 - m.distance / 64,
      similarity: m.similarity,
    })),
  } as unknown as ScanResolveResponse
}

interface RowResult {
  id: string
  dataset: string
  kind: BenchRow['kind']
  truth: string[]
  full: boolean
  outcome: string
  by: string | null
  cardId: string | null
  correct: boolean | null
  resolvedBy: string | null
  candidates: string[]
  pickerRank: number | null
  phashTop: string | null
  phashTopDistance: number | null
  vectorTop: string | null
  vectorSim: number | null
  vectorMargin: number | null
  ocr: { name?: string | null; number?: string | null; denominator?: string | null; setCode?: string | null; pass?: string } | null
  /** The capture's own read, before the strip vote (= `ocr` without --strip-frames). */
  single: { number?: string | null; denominator?: string | null; setCode?: string | null } | null
  stripVote: unknown
  /** The read's printed key against the truth (full-res cards only): the read
   *  used, and the capture's own. */
  pair: Verdict | null
  code: Verdict | null
  singlePair: Verdict | null
  singleCode: Verdict | null
  /** A bare number read (SVE/SVP/MEE/MEP only), against the truth: the read
   *  used, and the capture's own. Scored on every card row with a crop, not
   *  only full-res, because a false bare read anywhere is the gate. */
  bare: Verdict | null
  singleBare: Verdict | null
  /** The card the tie-gated hash named before the resolve leg was in (null: the hash named nothing). */
  hashClaim: string | null
  hashClaimName: string | null
  /** The resolve leg's confident answer, whoever settled the capture. */
  resolveTop: string | null
  resolveTopName: string | null
  /** The hash named a card and the resolve leg then confidently named a DIFFERENT one: today, a visible swap. */
  overruled: boolean
  /** IDENTIFIED, PRINTING OPEN (2026-12-05): the family the row landed named at, or null. */
  open: { kind: string; label: string } | null
  /** On an open row: the family is right (the truth is in the type/picture group of the first choice). */
  openRight: boolean | null
  /** On an open row: the truth's position among the offered printings (null: not offered). */
  openRank: number | null
}

/** Rows of one physical card, for `--strip-frames siblings:K`. */
const siblingsOf = new Map<string, BenchRow[]>()

/** The strip re-read's frames for a row, read as the device reads them. */
async function stripReads(r: BenchRow, jpeg: Buffer): Promise<(StripFields | null)[]> {
  if (!STRIP_FRAMES) return []
  let frames: Buffer[] = []
  if (STRIP_FRAMES.kind === 'jitter') frames = await jitterFrames(jpeg, r.id, STRIP_FRAMES.k, STRIP_FRAMES.sigma)
  else {
    const sibs = (siblingsOf.get(`${r.dataset}|${r.physicalId}`) ?? []).filter((x) => x.id !== r.id).slice(0, STRIP_FRAMES.k)
    for (const x of sibs) frames.push((await asCapture(x)).jpeg)
  }
  // The device's frame plan over them, one every 300 ms from the shutter.
  const picked = pickRereadFrames(frames.map((f, i) => ({ f, dtMs: 300 * (i + 1), sharpness: null })), REREAD_DEFAULTS)
  const out: (StripFields | null)[] = []
  for (const { f } of picked) out.push(await ocrCached(f, 'strip'))
  return out
}

async function runRow(r: BenchRow): Promise<RowResult> {
  const { jpeg, full } = await asCapture(r)
  const ph = await phashQuery(jpeg, 5)
  const single = OCR_ON ? await ocrCached(jpeg) : null
  // THE STRIP RE-READ, through the shipped vote (stripVote.ts). A pair that
  // outvotes the capture's own is only PROPOSED; `resolveVoted` below keeps it
  // when the card it resolves to is the one the name or picture point at.
  const voted = OCR_ON && STRIP_FRAMES ? combineStripReads(single, await stripReads(r, jpeg)) : single
  const vec = FUSION_ON ? vectorsFor(r.id, full) : []

  let s: IdentityState = initialIdentity()
  // router.ts /scan: within the bar AND no same-art reprint (artFamilies.ts) — unless `--guard off`.
  const phOpen = GUARD_ON && ph.matched && printingOpenFor(ph.matches[0]?.cardId)
  const phMay = !GUARD_ON || hashMayNameAlone(ph.matches[0]?.cardId, ph.matches.slice(1, 1 + HASH_NEIGHBOURS).map((m) => m.cardId))
  s = reduceIdentity(s, { type: 'phash', res: scanResponse(ph.matches, ph.matched && phMay, phOpen) })
  // What the hash claimed on its own (held or settled): the hash-first measure.
  const hashClaim = s.heldClaim ?? (s.by === 'phash' ? s.match : null)
  const resolveOnce = async (rd: OcrRead | null): Promise<ScanResolveResponse | null> => {
    const body = toResolveBody(rd, ph.matches, vec)
    if (!body) return null
    const outcome = await resolveCard(body.fields, body.priorMatches, port, {
      phashConfidentMax: PHASH_VETO,
      ...(GUARD_ON ? { artSiblings, printedTwins: printedTwinsOf, typeMates: typeMatesOf, energyTypeOf } : {}),
      ...(FUSION_ON ? { fusion: { vectorMatches: body.vectorMatches ?? [], modelId: MODEL_ID } } : {}),
    })
    return toWire(outcome)
  }
  const { read, result: resolved } = await resolveVoted(voted, resolveOnce, (x) => x, [...ph.matches, ...vec])
  s = reduceIdentity(s, { type: 'read', read })
  s = reduceIdentity(s, { type: 'resolve', resolved })

  const outcome = identityOutcome(s) ?? 'pending'
  const truth = new Set(r.truth)
  const top = resolvedIdentity(resolved)
  const cardId = s.match?.cardId ?? null
  const candidates = s.candidates.map((c) => c.cardId)
  const rank = candidates.findIndex((c) => truth.has(c))
  return {
    id: r.id,
    dataset: r.dataset,
    kind: r.kind,
    truth: r.truth,
    full,
    outcome,
    by: s.by,
    cardId,
    correct: s.phase === 'confident' ? (r.kind === 'card' ? truth.has(cardId!) : false) : null,
    resolvedBy: resolved?.resolvedBy ?? null,
    candidates: candidates.slice(0, 10),
    pickerRank: rank >= 0 ? rank : null,
    phashTop: ph.matches[0]?.cardId ?? null,
    phashTopDistance: ph.matches[0]?.distance ?? null,
    vectorTop: vec[0]?.cardId ?? null,
    vectorSim: vec[0]?.similarity ?? null,
    vectorMargin: vec[1] ? vec[0]!.similarity - vec[1].similarity : null,
    ocr: read ? { name: read.name, number: read.number, denominator: read.denominator, setCode: read.setCode, pass: read.pass, ...(read.numberBare ? { numberBare: true } : {}) } : null,
    single: single ? { number: single.number, denominator: single.denominator, setCode: single.setCode, ...(single.numberBare ? { numberBare: true } : {}) } : null,
    ...(() => {
      const keys = r.kind === 'card' ? r.truth.flatMap((t) => printedKey(cat, t) ?? []) : []
      return { bare: bareVerdict(read, keys), singleBare: bareVerdict(single, keys) }
    })(),
    stripVote: (read as { stripVote?: unknown } | null)?.stripVote ?? null,
    ...(() => {
      const keys = r.kind === 'card' ? r.truth.flatMap((t) => printedKey(cat, t) ?? []) : []
      if (!keys.length || !full) return { pair: null, code: null, singlePair: null, singleCode: null }
      return { pair: pairVerdict(read, keys), code: codeVerdict(read, keys), singlePair: pairVerdict(single, keys), singleCode: codeVerdict(single, keys) }
    })(),
    hashClaim: hashClaim?.cardId ?? null,
    hashClaimName: hashClaim?.name ?? null,
    resolveTop: top?.cardId ?? null,
    resolveTopName: top?.name ?? null,
    overruled: !!(hashClaim && top && top.cardId !== hashClaim.cardId),
    ...(() => {
      if (s.phase !== 'open' || !s.open) return { open: null, openRight: null, openRank: null }
      const choices = s.candidates.filter((c) => c.from === 'read').map((c) => c.cardId)
      const fam = new Set(choices[0] ? typeGroupOf(choices[0]) : [])
      const right = r.kind === 'card' && r.truth.some((t) => fam.has(t))
      const at = choices.findIndex((c) => truth.has(c))
      return { open: s.open, openRight: right, openRank: at >= 0 ? at : null }
    })(),
  }
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '—')

function summarise(rows: RowResult[], title: string): string[] {
  const cards = rows.filter((r) => r.kind === 'card' && r.truth.length && r.truth.every((t) => cat.byId.has(t)))
  const negs = rows.filter((r) => r.kind === 'negative' || r.kind === 'card-back')
  const conf = cards.filter((r) => r.correct !== null)
  const right = conf.filter((r) => r.correct)
  const opens = cards.filter((r) => r.correct === null && r.open)
  const openRight = opens.filter((r) => r.openRight)
  const needs = cards.filter((r) => r.correct === null && !r.open)
  const picker5 = needs.filter((r) => r.pickerRank !== null && r.pickerRank < 5)
  const negConf = negs.filter((r) => r.correct !== null)
  // Which path named each confident card: the ladder rung when the resolve
  // answer won, otherwise the identity source (`phash`).
  const by: Record<string, number> = {}
  for (const r of conf) {
    const k = r.by === 'printing' && r.resolvedBy ? r.resolvedBy : (r.by ?? '?')
    by[k] = (by[k] ?? 0) + 1
  }
  const fieldLine = (label: string, k: 'pair' | 'code' | 'singlePair' | 'singleCode') => {
    const t = { right: 0, wrong: 0, none: 0 }
    for (const r of cards) {
      const v = r[k]
      if (v) t[v]++
    }
    return `  ${label} right ${t.right} wrong ${t.wrong} none ${t.none}`
  }
  // THE BARE NUMBER (2026-12-05): right / wrong over every card row; `wrong`
  // includes a bare read off a card whose set prints a denominator (gate: 0).
  const bareLine = () => {
    const n = (k: 'bare' | 'singleBare', v: Verdict) => cards.filter((r) => r[k] === v).length
    return STRIP_FRAMES
      ? `  OCR bare, capture read right ${n('singleBare', 'right')} wrong ${n('singleBare', 'wrong')}; with strip vote right ${n('bare', 'right')} wrong ${n('bare', 'wrong')}`
      : `  OCR bare number right ${n('bare', 'right')} wrong ${n('bare', 'wrong')}`
  }
  // Overrides of the capture's own pair: proposed by the vote, then kept or
  // taken back by the consistency guard (stripOverride.ts), scored against the
  // printed truth.
  const overrideLine = () => {
    const sv = (r: RowResult) => r.stripVote as { overrode?: boolean; rejected?: string } | null
    const proposed = cards.filter((r) => sv(r)?.overrode)
    const kept = proposed.filter((r) => !sv(r)?.rejected)
    const v = (rs: RowResult[], k: 'pair' | 'singlePair', want: Verdict) => rs.filter((r) => r[k] === want).length
    return (
      `  override  proposed ${proposed.length} (capture pair right ${v(proposed, 'singlePair', 'right')} wrong ${v(proposed, 'singlePair', 'wrong')}), ` +
      `kept ${kept.length} (now right ${v(kept, 'pair', 'right')} wrong ${v(kept, 'pair', 'wrong')}), rejected ${proposed.length - kept.length}`
    )
  }
  // HASH-FIRST (HOLD_HASH_CLAIM): of the captures the hash named on its own,
  // how many did the resolve leg then confidently overrule (today a visible
  // swap on the row), with a different NAME or only a different printing, and
  // was the hash or the ladder right.
  const hashNamed = rows.filter((r) => r.hashClaim)
  const over = hashNamed.filter((r) => r.overruled)
  const overName = over.filter((r) => r.hashClaimName !== r.resolveTopName)
  const scored = (r: RowResult, id: string | null) => (r.kind === 'card' ? (id ? r.truth.includes(id) : null) : false)
  const hashWrong = hashNamed.filter((r) => scored(r, r.hashClaim) === false)
  const confirmed = hashNamed.filter((r) => r.resolveTop && r.resolveTop === r.hashClaim)
  return [
    `${title}: ${cards.length} cards, ${negs.length} negatives/backs`,
    `  hash-first ${hashNamed.length} hash-named (wrong ${hashWrong.length}); resolve leg confirmed ${confirmed.length}, silent ${hashNamed.length - confirmed.length - over.length}, overruled ${over.length} (name changed ${overName.length}; ladder right ${over.filter((r) => scored(r, r.resolveTop)).length}, hash right ${over.filter((r) => scored(r, r.hashClaim)).length})`,
    ...(STRIP_FRAMES
      ? [
          fieldLine('OCR pair, capture read   ', 'singlePair'),
          fieldLine('OCR pair, with strip vote', 'pair'),
          fieldLine('OCR code, capture read   ', 'singleCode'),
          fieldLine('OCR code, with strip vote', 'code'),
          overrideLine(),
        ]
      : [fieldLine('OCR pair (full-res)', 'pair'), fieldLine('OCR code (full-res)', 'code')]),
    bareLine(),
    `  AUTO-ID   ${right.length}/${cards.length}  ${pct(right.length, cards.length)}`,
    `  WRONG     ${conf.length - right.length}/${conf.length}  ${pct(conf.length - right.length, conf.length)} of confident answers`,
    `  NEG-FALSE ${negConf.length}/${negs.length}`,
    `  NAMED-OPEN ${openRight.length} (truth offered ${openRight.filter((r) => r.openRank !== null).length}, in first 3 ${openRight.filter((r) => r.openRank !== null && r.openRank < 3).length}); WRONG-TYPE ${opens.length - openRight.length}; open on negatives ${negs.filter((r) => r.open).length}`,
    `  needs-you ${needs.length}; truth in picker top-5 for ${picker5.length} (${pct(picker5.length, needs.length)})`,
    `  confident by: ${Object.entries(by)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
  ]
}

const all: RowResult[] = []
// Byte-identical crops filed under different capture ids (the label audit
// found 7 such groups in scan-telemetry) are one observation, not several: the
// first is scored and the rest are skipped, so a duplicated crop cannot weight
// the numbers.
const seenCrops = new Set<string>()
let duplicates = 0
for (const ds of DATASETS) {
  for (const r of loadDataset(ds)) {
    const k = `${r.dataset}|${r.physicalId}`
    siblingsOf.set(k, [...(siblingsOf.get(k) ?? []), r])
  }
}
for (const ds of DATASETS) {
  const rows = loadDataset(ds).filter((r) => r.kind !== 'exclude')
  process.stdout.write(`${ds}: ${rows.length} rows `)
  for (const r of rows) {
    const key = sha(fs.readFileSync(r.cropFullPath ?? r.cropPath))
    if (seenCrops.has(key)) {
      duplicates++
      continue
    }
    seenCrops.add(key)
    all.push(await runRow(r))
    process.stdout.write('.')
  }
  process.stdout.write('\n')
}
if (duplicates) console.log(`skipped ${duplicates} byte-identical duplicate crops`)

const lines = [`# scan-bench ${LABEL}  (${new Date().toISOString()})`, '']
lines.push(...summarise(all, 'ALL'), '')
lines.push(...summarise(all.filter((r) => r.full), 'FULL-RES crops (OCR meaningful)'), '')
for (const ds of DATASETS) lines.push(...summarise(all.filter((r) => r.dataset === ds), ds), '')
console.log(lines.join('\n'))
fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify({ label: LABEL, at: new Date().toISOString(), rows: all }, null, 1))
fs.writeFileSync(path.join(OUT, `${LABEL}.md`), lines.join('\n'))
console.log(`-> ${path.join(OUT, LABEL)}.{json,md}`)
