// Deck-box art: what a deck LOOKS like, derived from what is IN it.
//
// This module is the whole rulebook and nothing else — pure functions of a
// deck's card rows, a few catalog facts and (optionally) one colour sampled
// from card art. No fetching, no DOM, no randomness that isn't seeded from the
// deck. The same inputs always give the same `DeckArtSpec`, so a deck's box
// never changes colour between visits unless its cards did.
//
// It is deliberately shaped so it could move server-side unchanged: GET /decks
// already loads every deck's rows and Pokémon types to validate them, and an
// `art` field computed there would remove the client's per-deck fetch (see
// research/DECK-BOX-ART.md, "Where this should end up").
//
// The rules, in one paragraph: the FEATURED POKÉMON are up to three — the main
// attacker, a second attacker if the deck has a real co-star, and the deck's
// main SUPPORT Pokémon. Attackers the deck's own NAME names come first, in the
// order the name gives them ("Gengar ex / Bastiodon", "Hide 'n' Sneak
// (Dhelmise)"): that is the player saying what the deck is. Otherwise, and for
// the remaining attacker slot, it is the evolution lines the deck invests the
// most copies in, weighted by stage, rule box, best damage (a scaling "30+"
// counts as what it grows to, not its printed base) and whether that attack is
// paid for by the energy the deck actually plays. An ENGINE — a Pokémon whose
// activated Ability is its job and whose attack is an afterthought (Pidgeot ex,
// Dudunsparce, Munkidori, Oricorio ex) — never takes an attacker's slot while
// the deck has an attacker; it is a candidate for the SUPPORT slot instead,
// which goes to an engine the deck's name names ("Mega Charizard X /
// Oricorio"), else to the best-scoring engine the deck runs at least
// SUPPORT_MIN_COPIES of (a one-copy Fezandipiti is a tech, not the deck's
// support). A pre-evolution is never featured. The ENERGY TYPES come from the
// energy cards and from the attack costs of the featured attackers. The deck's STYLE
// (power, engine, control, swarm, balanced) is read off the same facts. The
// box's generated PANEL ART is chosen by the leading energy type, the STUDIO
// by the style, each variant by the deck's hash; both are recoloured by
// gradient maps built from the palette — the box in its energy type's colour
// with the second type or the main attacker's art as the highlight, the
// studio lit in the art's own colour.

import { hexToOklch, hueDelta, oklchToHex, type Oklch } from './color'

/** Bump when a rule changes: every cached spec carries it and is re-derived on mismatch. */
export const DERIVE_VERSION = 4

export const ENERGY_TYPES = [
  'Grass',
  'Fire',
  'Water',
  'Lightning',
  'Psychic',
  'Fighting',
  'Darkness',
  'Metal',
  'Fairy',
  'Dragon',
  'Colorless',
] as const
export type EnergyType = (typeof ENERGY_TYPES)[number]

/** The subset of a deck-detail card row (`DeckCard` in lib/api.ts) the art reads. */
export interface ArtCardRow {
  cardId: string
  name: string
  section: 'pokemon' | 'trainer' | 'energy'
  stage: string | null
  quantity: number
  images: { low: string; high: string }
}

/** The subset of GET /cards/:id the art reads. `cost` arrives as "Fire,Fire" today; an array is accepted too. */
export interface ArtCardFacts {
  types: string[]
  evolvesFrom: string | null
  attacks: { cost: string | readonly string[] | null; damage: string | null; effect?: string | null }[]
  /** the card's Abilities; `effect` (when known) tells an activated engine from a passive one */
  abilities?: readonly ({ effect?: string | null } | unknown)[]
}

/**
 * What a featured card is on the box: one of the deck's (up to two) ATTACKERS,
 * or its SUPPORT — the engine that sets them up. A deck with no attacker at all
 * features its strongest engine as an attacker would be, in the main slot.
 */
export type FeaturedRole = 'attacker' | 'support'

export interface FeaturedCard {
  cardId: string
  name: string
  low: string
  high: string
  /** absent on a hand-built spec (the /design gallery): read as 'attacker' */
  role?: FeaturedRole
}

/**
 * How the deck plays, read off its list — it picks the studio the box is shot
 * in and the title treatment its name is printed in:
 *
 *   power     the main attacker is a rule-box Pokémon hitting for 200+
 *   engine    an evolution engine: the main attacker is a Stage 2
 *   control   barely any energy (≤ 4 energy cards): stall, mill, lock
 *   swarm     single-prize: nothing featured has a rule box
 *   balanced  everything else
 */
export type DeckStyle = 'power' | 'engine' | 'control' | 'swarm' | 'balanced'
export const DECK_STYLES: readonly DeckStyle[] = ['power', 'engine', 'control', 'swarm', 'balanced']

export interface DeckArtPalette {
  /** studio wall, top → just above the sweep */
  wall: string
  wallLow: string
  /** studio floor, front edge → back */
  floor: string
  floorLow: string
  /** the key light pooled behind the box */
  key: string
  /** box faces */
  box: string
  boxDeep: string
  boxLight: string
  /** the label band the energy icons sit on */
  band: string
  /** title and highlight colours */
  accent: string
  accent2: string
  /**
   * Gradient maps for the generated (grayscale) artwork, darkest stop first:
   * the box panel's luminance runs shadow → box colour → highlight, the
   * backdrop's runs near-black → tinted wall → the key light's colour.
   */
  boxMap: string[]
  backdropMap: string[]
}

export interface DeckArtSpec {
  v: number
  /**
   * 0–3 cards: the main attacker, then the co-star attacker (if any), then the
   * support (if any). Empty for a deck with no Pokémon.
   */
  featured: FeaturedCard[]
  /** 0–3 energy types, strongest first. */
  types: EnergyType[]
  palette: DeckArtPalette
  style: DeckStyle
  /** ids into the generated art library (art/MANIFEST.json); null = paint the plain box/studio */
  art: { box: string | null; backdrop: string | null }
  /** true when the spec was derived from the deck summary alone (no cards known yet). */
  provisional: boolean
}

// ── Seeded hashing ───────────────────────────────────────────────────────────

/** FNV-1a, 32-bit. Stable across engines (only integer maths). */
export function hashString(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** mulberry32: a tiny seeded PRNG, deterministic for a given seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ── Energy types ─────────────────────────────────────────────────────────────

const TYPE_WORD = /\b(Grass|Fire|Water|Lightning|Psychic|Fighting|Darkness|Metal|Fairy|Dragon)\b/i

/** Canonical type for a free-text type name ("fire", "Dark", "Steel" …), or null. */
export function normalizeType(raw: string | null | undefined): EnergyType | null {
  if (!raw) return null
  const t = raw.trim().toLowerCase()
  if (t === 'steel') return 'Metal'
  if (t === 'dark') return 'Darkness'
  if (t === 'electric') return 'Lightning'
  if (t === 'normal') return 'Colorless'
  const hit = ENERGY_TYPES.find((e) => e.toLowerCase() === t)
  return hit ?? null
}

/**
 * The type an energy card PROVIDES, read off its name: "Fire Energy",
 * "Basic Fire Energy", "Hiding Darkness Energy" all say so in words. Special
 * energy that names no type (Jet, Double Turbo, Luminous, Reversal …) is
 * deliberately null: it says nothing about the deck's colours.
 */
export function energyTypeFromName(name: string): EnergyType | null {
  const m = TYPE_WORD.exec(name)
  return m ? normalizeType(m[1]) : null
}

/** Attack cost symbols, whatever shape the API sent them in. */
export function costSymbols(cost: string | readonly string[] | null | undefined): EnergyType[] {
  if (!cost) return []
  const parts = typeof cost === 'string' ? cost.split(',') : cost
  const out: EnergyType[] = []
  for (const p of parts) {
    const t = normalizeType(p)
    if (t) out.push(t)
  }
  return out
}

/** Printed damage → a comparable number. "180+" and "70×" scale up; "" is 0. */
export function damageValue(damage: string | null | undefined): number {
  if (!damage) return 0
  const m = /(\d+)/.exec(damage)
  if (!m) return 0
  const n = Number(m[1])
  if (/[×x*]/.test(damage)) return n * 2.5
  if (/\+/.test(damage)) return n * 1.25
  return n
}

// ── Featured Pokémon ─────────────────────────────────────────────────────────

const RULE_BOX_SUFFIX = /\s(ex|EX|GX|V|VMAX|VSTAR|V-UNION|BREAK|LV\.X|Prime|LEGEND|◇|☆)$/
const STAGE_WEIGHT: Record<string, number> = {
  basic: 1,
  stage1: 1.3,
  stage2: 1.6,
  vmax: 1.5,
  vstar: 1.5,
  'v-union': 1.4,
  break: 1.2,
  mega: 1.5,
  restored: 1.1,
}

export function stageWeight(stage: string | null | undefined): number {
  if (!stage) return 1
  return STAGE_WEIGHT[stage.replace(/\s+/g, '').toLowerCase()] ?? 1
}

export function ruleBoxWeight(name: string): number {
  if (RULE_BOX_SUFFIX.test(name) || /^Mega\s/.test(name)) return 1.4
  if (/^Radiant\s/.test(name)) return 1.15
  return 1
}

const nameKey = (name: string) => name.trim().toLowerCase()

/** How often a strategy guide names this card — a guide spends its words on the attackers. */
export function mentionCount(name: string, strategyMd: string | null | undefined): number {
  if (!strategyMd) return 0
  const esc = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}(?=$|[^\\p{L}\\p{N}])`, 'giu')
  let n = 0
  while (re.exec(strategyMd)) n++
  return n
}

/** Where a Pokémon's name appears in the deck's name: start offset and matched length. */
export interface TitleSpan {
  start: number
  len: number
}

const REGIONAL = /^(Alolan|Galarian|Hisuian|Paldean|Mega)\s+/i
const OWNER_PREFIX = /^[\p{L}\p{N}.\- ]+?['’]s\s+/u

interface TitleMatch extends TitleSpan {
  /** the card's own name, with or without its rule-box tag — not a shortened alias */
  explicit: boolean
}

/** Every whole-word occurrence of a Pokémon's name forms in the deck name. */
function titleMatches(name: string, deckName: string): TitleMatch[] {
  const full = name.trim()
  // Explicit: the name as printed, or without the rule-box tag ("Gengar" for
  // Gengar ex) — the way players write card names. Aliases: also without the
  // trainer's possessive ("Roserade" for Cynthia's Roserade), the regional form
  // ("Zoroark" for Hisuian Zoroark) or "Mega" ("Lucario" for Mega Lucario ex).
  const explicit = new Set<string>([full, full.replace(RULE_BOX_SUFFIX, '')])
  const forms = new Set<string>(explicit)
  for (const f of [...forms]) forms.add(f.replace(OWNER_PREFIX, ''))
  for (const f of [...forms]) forms.add(f.replace(REGIONAL, ''))
  const out: TitleMatch[] = []
  for (const f of forms) {
    if (f.length < 3) continue
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${esc})(?=$|[^\\p{L}\\p{N}])`, 'giu')
    for (let m = re.exec(deckName); m; m = re.exec(deckName)) {
      out.push({ start: m.index + m[1].length, len: m[2].length, explicit: explicit.has(f) })
      re.lastIndex = m.index + m[1].length + 1
    }
  }
  return out
}

const earliest = (spans: readonly TitleSpan[]): TitleSpan | null => {
  let best: TitleSpan | null = null
  for (const s of spans) {
    if (!best || s.start < best.start || (s.start === best.start && s.len > best.len)) best = { start: s.start, len: s.len }
  }
  return best
}
const spanOverlaps = (a: TitleSpan, b: TitleSpan) => a.start < b.start + b.len && b.start < a.start + a.len
const within = (a: TitleSpan, b: TitleSpan) => a.start >= b.start && a.start + a.len <= b.start + b.len && a.len < b.len

/**
 * Where the deck's own name names each of these Pokémon (null: it doesn't).
 * Whole words only, so "Pidgeot" is not found inside "Pidgeotto".
 *
 * A card's EXPLICIT name (as printed, or without its rule-box tag) always wins
 * over another card's shortened ALIAS: in "Zoroark / N's Zoroark ex" the first
 * "Zoroark" is the plain Zoroark, and N's Zoroark ex is the one later in the
 * title, not a second claim on the first. So:
 *   1. explicit matches are kept, except one lying inside another card's longer
 *      explicit match (the "Zoroark" inside "N's Zoroark ex");
 *   2. a card with a kept explicit match is placed at its earliest one;
 *   3. any other card falls back to its aliases, but only where they overlap no
 *      kept explicit match.
 */
export function assignTitles(names: readonly string[], deckName: string | null | undefined): Map<string, TitleSpan | null> {
  const out = new Map<string, TitleSpan | null>()
  if (!deckName) {
    for (const n of names) out.set(n, null)
    return out
  }
  const all = names.map((n) => ({ name: n, matches: titleMatches(n, deckName) }))
  const explicitAll = all.flatMap((a) => a.matches.filter((m) => m.explicit).map((m) => ({ owner: a.name, m })))
  const kept = explicitAll.filter(({ owner, m }) => !explicitAll.some((o) => o.owner !== owner && within(m, o.m)))
  for (const { name, matches } of all) {
    const mine = kept.filter((k) => k.owner === name).map((k) => k.m)
    if (mine.length) {
      out.set(name, earliest(mine))
      continue
    }
    const aliases = matches.filter((m) => !m.explicit && !kept.some((k) => spanOverlaps(m, k.m)))
    out.set(name, earliest(aliases))
  }
  return out
}

/** Where the deck's name names this one Pokémon, or null (see assignTitles). */
export function titleSpan(name: string, deckName: string | null | undefined): TitleSpan | null {
  return assignTitles([name], deckName).get(name) ?? null
}

export interface Candidate {
  /** representative printing: the row with the most copies */
  cardId: string
  name: string
  stage: string | null
  images: { low: string; high: string }
  copies: number
  mentions: number
  /** where the deck's name names it (null: it doesn't) */
  title?: TitleSpan | null
  /** cheap score from the deck rows alone — decides which candidates get catalog facts */
  preScore: number
}

/**
 * Every distinct Pokémon in the deck, ranked by what the deck rows alone say.
 * Printings are folded by NAME (two prints of Charizard ex are one line), the
 * representative print being the one the deck runs most of.
 */
export function rankCandidates(
  rows: readonly ArtCardRow[],
  strategyMd?: string | null,
  deckName?: string | null,
): Candidate[] {
  const byName = new Map<string, { best: ArtCardRow; copies: number }>()
  for (const r of rows) {
    if (r.section !== 'pokemon' || r.quantity <= 0) continue
    const k = nameKey(r.name)
    const prev = byName.get(k)
    if (!prev) byName.set(k, { best: r, copies: r.quantity })
    else {
      prev.copies += r.quantity
      if (r.quantity > prev.best.quantity) prev.best = r
    }
  }
  const titles = assignTitles([...byName.values()].map((v) => v.best.name), deckName)
  const out: Candidate[] = []
  for (const { best, copies } of byName.values()) {
    const mentions = mentionCount(best.name, strategyMd)
    const title = titles.get(best.name) ?? null
    // A Pokémon the deck is named after always gets its catalog facts.
    const preScore =
      copies *
      stageWeight(best.stage) *
      ruleBoxWeight(best.name) *
      (1 + 0.12 * Math.min(mentions, 5)) *
      (title ? 4 : 1)
    out.push({
      cardId: best.cardId,
      name: best.name,
      stage: best.stage,
      images: best.images,
      copies,
      mentions,
      title,
      preScore,
    })
  }
  // Ties break on name so the order — and therefore the art — is stable.
  out.sort((a, b) => b.preScore - a.preScore || a.name.localeCompare(b.name))
  return out
}

/** How many of the top pre-ranked candidates are worth a catalog lookup. */
export const FACTS_FOR_TOP = 6

/** The deck's basic-energy weights by type (energy cards only). */
export function energyCardWeights(rows: readonly ArtCardRow[]): Map<EnergyType, number> {
  const w = new Map<EnergyType, number>()
  for (const r of rows) {
    if (r.section !== 'energy') continue
    const t = energyTypeFromName(r.name)
    if (t) w.set(t, (w.get(t) ?? 0) + r.quantity)
  }
  return w
}

export interface ScoredCandidate extends Candidate {
  score: number
  /** a pre-evolution of a stronger line in the deck — never featured over it */
  preEvolution: boolean
  /**
   * an Ability engine with an incidental attack (see isEngine) — never in an
   * attacker's slot while there is an attacker, but a candidate for the support slot
   */
  engine: boolean
  /**
   * attacker, engine, or UNKNOWN: no catalog facts yet, so nobody can say. An
   * unknown is never taken for an attacker; the caller fetches facts for every
   * unknown that could be featured (factsStillNeeded) before the final pick.
   */
  role: 'attacker' | 'engine' | 'unknown'
}

type ArtAttack = ArtCardFacts['attacks'][number]

/** A "30+", "70×" or "… for each …" attack grows during a game; its printed number undersells it. */
const SCALES = /[+×x*]\s*$/
const SCALES_IN_TEXT = /\bfor each\b/i
/** An attack that prints no number but deals damage in its text ("does 100 damage to", "place 4 damage counters on"). */
const DEALS_DAMAGE_IN_TEXT = /\bdoes \d+ damage\b|\bdamage counters? on\b/i

export function attackScales(a: ArtAttack): boolean {
  return (!!a.damage && SCALES.test(a.damage.trim())) || (!!a.effect && SCALES_IN_TEXT.test(a.effect))
}

/** Floor for a scaling attack whose text gives no fixed bonus ("10+ for each …"). */
export const SCALING_FLOOR = 120
/** What a no-number attack that places damage is worth. */
export const TEXT_DAMAGE = 100
const MORE_DAMAGE = /\b(\d+) more damage\b/i

/**
 * An attack's damage for ranking purposes. A "+" attack whose text adds a
 * fixed bonus counts as base + bonus (Dhelmise's "30+ … 140 more damage" is
 * 170); any other scaling attack counts at least SCALING_FLOOR; an attack
 * that prints no number but places damage in its text counts TEXT_DAMAGE.
 */
export function attackValue(a: ArtAttack): number {
  let d = damageValue(a.damage)
  if (!d && a.effect && DEALS_DAMAGE_IN_TEXT.test(a.effect)) d = TEXT_DAMAGE
  if (!attackScales(a) || d === 0) return d
  const bonus = a.effect && !SCALES_IN_TEXT.test(a.effect) ? MORE_DAMAGE.exec(a.effect) : null
  const base = /(\d+)/.exec(a.damage ?? '')
  return bonus && base ? Math.max(d, Number(base[1]) + Number(bonus[1])) : Math.max(d, SCALING_FLOOR)
}

/** An engine's attack is an afterthought below this (Pidgeot ex's 120, Dudunsparce's 90). */
export const ENGINE_MAX_DAMAGE = 150
// "As often as you like during your turn" is activated too (Oricorio ex's
// Excited Turbo attaches energy; Gardevoir ex's Psychic Embrace does the same,
// but its 190 attack keeps it an attacker).
const ACTIVATED = /once during your turn|as often as you like during your turn|when you play this pok[eé]mon/i

/**
 * An ENGINE: a Pokémon whose activated Ability is why it is in the deck — draw,
 * search, damage-moving — and whose best attack is a flat number below
 * ENGINE_MAX_DAMAGE. Passive Abilities (Gengar ex's Gnawing Curse, Banette's
 * Hide 'n' Sneak) do not make an engine, and nor does an attack that scales.
 * An Ability with no text known is assumed to be activated.
 */
export function isEngine(f: ArtCardFacts): boolean {
  const abilities = f.abilities ?? []
  if (abilities.length === 0) return false
  const activated = abilities.some((ab) => {
    const effect = ab && typeof ab === 'object' && 'effect' in ab ? (ab as { effect?: string | null }).effect : null
    return !effect || ACTIVATED.test(effect)
  })
  if (!activated) return false
  if (f.attacks.some(attackScales)) return false
  return Math.max(0, ...f.attacks.map(attackValue)) < ENGINE_MAX_DAMAGE
}

/**
 * Final attacker score. Candidates without facts keep neutral attack and
 * alignment factors, so a lookup that failed degrades to the pre-score order
 * rather than to nonsense.
 */
export function scoreCandidates(
  candidates: readonly Candidate[],
  facts: ReadonlyMap<string, ArtCardFacts>,
  deckEnergy: ReadonlyMap<EnergyType, number>,
): ScoredCandidate[] {
  const byName = new Map(candidates.map((c) => [nameKey(c.name), c]))
  // Evolution lines: fold a pre-evolution's copies into what it evolves into
  // (half weight — they are the same investment, counted once), and mark it so
  // a Charmander is never the deck's face while a Charizard ex is in it.
  const lineCopies = new Map(candidates.map((c) => [nameKey(c.name), c.copies]))
  const pre = new Set<string>()
  for (const c of candidates) {
    const f = facts.get(c.cardId)
    let from = f?.evolvesFrom ? nameKey(f.evolvesFrom) : null
    // Walk up the line as far as the facts we have go (Charizard ← Charmeleon ← Charmander).
    let depth = 0
    while (from && byName.has(from) && depth < 3) {
      pre.add(from)
      const prev = byName.get(from)!
      lineCopies.set(nameKey(c.name), (lineCopies.get(nameKey(c.name)) ?? 0) + prev.copies * 0.5)
      const pf = facts.get(prev.cardId)
      from = pf?.evolvesFrom ? nameKey(pf.evolvesFrom) : null
      depth++
    }
  }
  return candidates.map((c) => {
    const f = facts.get(c.cardId)
    let attack = 0.8
    let align = 1
    let support = 1
    let engine = false
    if (f) {
      let best = 0
      let bestCost: EnergyType[] = []
      for (const a of f.attacks) {
        const d = attackValue(a)
        if (d > best || (d === best && bestCost.length === 0)) {
          best = d
          bestCost = costSymbols(a.cost)
        }
      }
      // Compressed on purpose: damage separates attackers from support, but a
      // 3-3 VSTAR line whose attack copies others' (Regidrago's Apex Dragon
      // prints no damage at all) must still outrank a one-copy 200-damage tech.
      attack = 0.6 + Math.min(best, 280) / 350
      const paid = bestCost.filter((t) => t !== 'Colorless')
      const share = paid.length ? paid.filter((t) => deckEnergy.has(t)).length / paid.length : 0.5
      align = 0.8 + 0.4 * share
      // An Ability-led Pokémon with no real attack is engine, not attacker.
      engine = isEngine(f)
      if (engine) support = 0.55
    }
    const copies = lineCopies.get(nameKey(c.name)) ?? c.copies
    const score =
      Math.log2(1 + copies) *
      stageWeight(c.stage) *
      ruleBoxWeight(c.name) *
      attack *
      align *
      support *
      (1 + 0.12 * Math.min(c.mentions, 5))
    const role = !f ? 'unknown' : engine ? 'engine' : 'attacker'
    return { ...c, score, preEvolution: pre.has(nameKey(c.name)), engine, role }
  })
}

/** A second card is featured only if it is a real co-star, not a tech. */
export const SECOND_CARD_RATIO = 0.3

const overlaps = (a: TitleSpan, b: TitleSpan) => a.start < b.start + b.len && b.start < a.start + a.len

/** An engine the name does not name is the deck's support only if the deck runs at least this many of it. */
export const SUPPORT_MIN_COPIES = 2

/** A featured candidate and the slot it fills. */
export interface FeaturedPick extends ScoredCandidate {
  as: FeaturedRole
}

/**
 * The box's Pokémon — up to two attackers, then one support:
 *
 *   1. Attackers the deck's name names, in the order the name gives them.
 *      Where two names overlap ("Mega Charizard X" also contains "Charizard")
 *      the longer one is the one meant; where two prints answer to one name
 *      (Dudunsparce, Dudunsparce ex) the stronger one.
 *   2. Then the best-scoring attackers. A second attacker only if it scores at
 *      least SECOND_CARD_RATIO of the first: a co-star, not a one-copy tech.
 *   3. Then the SUPPORT: an ENGINE (isEngine) the deck's name names ("Mega
 *      Sharpedo ex / Munkidori", "Mega Charizard X / Oricorio"), else the
 *      best-scoring engine the deck runs at least SUPPORT_MIN_COPIES of. An
 *      engine never takes an attacker's slot while the deck has an attacker.
 *
 * A deck with no attacker at all features its best card in the main slot (an
 * unknown before a known engine), a second only if it attacks, and no support.
 * A pre-evolution is never featured over its own line, named or not.
 */
export function pickFeatured(scored: readonly ScoredCandidate[]): FeaturedPick[] {
  return pick(scored, false)
}

/**
 * The candidates with no facts yet that COULD be featured: the ones the pick
 * would choose if every unknown turned out to be an attacker — or, for the
 * support slot, an engine. Until this is empty the pick is not final — fetch
 * their facts and derive again.
 */
export function unresolvedCandidates(scored: readonly ScoredCandidate[]): ScoredCandidate[] {
  return pick(scored, true).filter((c) => c.role === 'unknown')
}

function pick(scored: readonly ScoredCandidate[], unknownMayBeAnything: boolean): FeaturedPick[] {
  const evolved = scored.filter((c) => !c.preEvolution)
  if (evolved.length === 0) return []
  const attackers = pickAttackers(evolved, unknownMayBeAnything)
  const out: FeaturedPick[] = attackers.map((c) => ({ ...c, as: 'attacker' }))
  const main = attackers[0]
  if (main.role === 'attacker' || (unknownMayBeAnything && main.role === 'unknown')) {
    const rest = evolved.filter((c) => !attackers.includes(c))
    if (unknownMayBeAnything) {
      // Every unknown that could take the support slot needs its facts: an
      // unknown's score leaves out its evolution line (evolvesFrom is a fact),
      // so comparing it with a known engine now could stop the lookups early
      // and cache the weaker support.
      for (const c of supportEligible(rest, attackers, true)) {
        if (c.role === 'unknown') out.push({ ...c, as: 'support' })
      }
    }
    const support = pickSupport(rest, attackers, unknownMayBeAnything)
    if (support && !out.some((o) => o.cardId === support.cardId)) out.push({ ...support, as: 'support' })
  }
  return out
}

const byScore = (a: ScoredCandidate, b: ScoredCandidate) => b.score - a.score || a.name.localeCompare(b.name)
const byTitle = (a: ScoredCandidate & { title: TitleSpan }, b: ScoredCandidate & { title: TitleSpan }) =>
  a.title.start - b.title.start || b.title.len - a.title.len || byScore(a, b)
const isNamed = (c: ScoredCandidate): c is ScoredCandidate & { title: TitleSpan } => c.title != null

/** Steps 1–2 of pickFeatured: one or two attackers, main first. Never empty for a non-empty pool. */
function pickAttackers(evolved: readonly ScoredCandidate[], unknownMayAttack: boolean): ScoredCandidate[] {
  const attacks = (c: ScoredCandidate) => c.role === 'attacker' || (unknownMayAttack && c.role === 'unknown')

  const picked: ScoredCandidate[] = []
  const named = evolved.filter(isNamed).filter(attacks).sort(byTitle)
  for (const c of named) {
    if (picked.some((p) => p.title && overlaps(p.title, c.title))) continue
    picked.push(c)
    if (picked.length === 2) return picked
  }

  const rest = evolved.filter((c) => !picked.includes(c))
  const attackers = rest.filter(attacks).sort(byScore)
  if (picked.length === 0) {
    // No attacker known: a card we know nothing about (a failed lookup) before
    // a known engine — that result is never cached — and an engine last.
    const unknown = rest.filter((c) => c.role === 'unknown').sort(byScore)
    const pool = attackers.length ? attackers : unknown.length ? unknown : rest.slice().sort(byScore)
    const first = pool[0]
    picked.push(first)
    const second = attackers.find((c) => c !== first)
    if (second && second.score >= first.score * SECOND_CARD_RATIO) picked.push(second)
    return picked
  }
  const second = attackers[0]
  if (second && second.score >= picked[0].score * SECOND_CARD_RATIO) picked.push(second)
  return picked
}

/** Step 3 of pickFeatured: the support, or null. */
function pickSupport(
  rest: readonly ScoredCandidate[],
  attackers: readonly ScoredCandidate[],
  unknownMaySupport: boolean,
): ScoredCandidate | null {
  const eligible = supportEligible(rest, attackers, unknownMaySupport)
  const named = eligible.filter((c) => namedApart(c, attackers)).sort(byTitle)
  if (named.length) return named[0]
  return eligible.filter((c) => c.copies >= SUPPORT_MIN_COPIES).sort(byScore)[0] ?? null
}

/**
 * The candidates that may take the support slot: engines (or, while facts are
 * missing, unknowns) that are not another print of a featured Pokémon, and are
 * either named by the deck (not overlapping an attacker's name) or run at
 * SUPPORT_MIN_COPIES or more.
 */
function supportEligible(
  rest: readonly ScoredCandidate[],
  attackers: readonly ScoredCandidate[],
  unknownMaySupport: boolean,
): ScoredCandidate[] {
  // Another print of a featured Pokémon (Dudunsparce beside Dudunsparce ex) adds nothing to the box.
  const species = (name: string) => nameKey(name.replace(RULE_BOX_SUFFIX, '').replace(/^Mega\s+/i, ''))
  const shown = new Set(attackers.map((c) => species(c.name)))
  return rest.filter((c) => {
    if (!(c.role === 'engine' || (unknownMaySupport && c.role === 'unknown'))) return false
    if (shown.has(species(c.name))) return false
    return namedApart(c, attackers) || c.copies >= SUPPORT_MIN_COPIES
  })
}

/** Named by the deck, and not by the same words as a featured attacker. */
function namedApart(
  c: ScoredCandidate,
  attackers: readonly ScoredCandidate[],
): c is ScoredCandidate & { title: TitleSpan } {
  return isNamed(c) && !attackers.some((p) => p.title && overlaps(p.title, c.title))
}

/**
 * The deck's energy types, strongest first. Energy cards count once per copy.
 * The FEATURED attackers' attack costs count twice per symbol (the main
 * attacker in full, a co-star at 60%), and the main attacker's best attack
 * counts again — it is the attack the deck is built to pay for, which is what
 * lets Raging Bolt's Lightning/Fighting lead a list that runs more Grass for
 * Ogerpon. Other Pokémon's costs are ignored: a one-copy tech's Water cost
 * does not make a Water deck. A GLC deck's declared type always leads. A deck
 * that pays for everything with Colorless shows Colorless — or, if its main
 * attacker has no costs at all, that Pokémon's own type.
 */
export function deriveTypes(
  deckEnergy: ReadonlyMap<EnergyType, number>,
  featured: readonly ScoredCandidate[],
  facts: ReadonlyMap<string, ArtCardFacts>,
  glcType?: string | null,
): EnergyType[] {
  const w = new Map<EnergyType, number>()
  const add = (t: EnergyType, n: number) => w.set(t, (w.get(t) ?? 0) + n)
  for (const [t, n] of deckEnergy) add(t, n)
  let sawColorless = false
  featured.slice(0, 2).forEach((c, i) => {
    const f = facts.get(c.cardId)
    if (!f) return
    // With no typed energy at all, the co-star's costs are a guess the deck
    // never pays; only the main attacker speaks for it.
    const role = i === 0 ? 1 : deckEnergy.size ? 0.6 : 0
    if (role === 0) return
    let best: EnergyType[] = []
    let bestDamage = -1
    for (const a of f.attacks) {
      const cost = costSymbols(a.cost)
      const d = attackValue(a)
      if (d > bestDamage) {
        bestDamage = d
        best = cost
      }
      for (const t of cost) {
        if (t === 'Colorless') sawColorless = true
        else add(t, 2 * role)
      }
    }
    if (i === 0) for (const t of best) if (t !== 'Colorless') add(t, 2)
  })
  const glc = normalizeType(glcType)
  let ranked = [...w.entries()]
    .sort((a, b) => b[1] - a[1] || ENERGY_TYPES.indexOf(a[0]) - ENERGY_TYPES.indexOf(b[0]))
    .map(([t]) => t)
  if (ranked.length) {
    const top = w.get(ranked[0])!
    ranked = ranked.filter((t) => w.get(t)! >= top * 0.18)
  }
  if (glc) ranked = [glc, ...ranked.filter((t) => t !== glc)]
  if (ranked.length === 0 && featured.length) {
    const own = normalizeType(facts.get(featured[0].cardId)?.types[0])
    ranked = sawColorless || !own ? ['Colorless'] : [own]
  }
  return ranked.slice(0, 3)
}

// ── Palette ──────────────────────────────────────────────────────────────────

/**
 * Each type's colour, as the box paints it. These follow the energy tokens
 * (--color-energy-* in theme.css, matched to the symbols printed on the
 * cards), so the box and the energy tokens on its band agree. They are
 * written out rather than read from CSS because the palette maths needs
 * numbers. Fighting is pulled a little towards earth, so a Fighting box is not
 * mistaken for a Fire one at a glance. Darkness is a shade deeper, to read as
 * a dark box rather than a teal one. Metal is a shade deeper too, so it counts
 * as a mid-tone and can carry a light accent: gold on steel, not mud on
 * silver. If the tokens are retuned, update these with them.
 */
export const TYPE_COLORS: Record<EnergyType, string> = {
  Grass: '#4fa83b',
  Fire: '#e0472c',
  Water: '#2b9de0',
  Lightning: '#f5c41f',
  Psychic: '#a052b8',
  Fighting: '#b8642f',
  Darkness: '#1d5a6d',
  Metal: '#959794',
  Fairy: '#dc4c8c',
  Dragon: '#b09a2c',
  Colorless: '#ebe9e3',
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * Snap a sampled colour to a coarse grid (15° hue, 0.02 chroma, 0.04
 * lightness). Two browsers can decode and downscale the same image to
 * slightly different pixels; the snap is what makes "same deck, same colours"
 * hold across devices, not just across visits.
 */
export function quantizeSwatch(c: Oklch): Oklch {
  const snap = (x: number, step: number) => Number((Math.round(x / step) * step).toFixed(4))
  return { l: snap(c.l, 0.04), c: snap(c.c, 0.02), h: snap(c.h, 15) % 360 }
}


export function derivePalette(types: readonly EnergyType[], art: Oklch | null): DeckArtPalette {
  const t1 = hexToOklch(TYPE_COLORS[types[0] ?? 'Colorless'])
  const t2 = types[1] ? hexToOklch(TYPE_COLORS[types[1]]) : null
  const artUsable = art && art.c >= 0.05 ? art : null
  const hex = oklchToHex

  // BOX — the leading energy type, as a lit printed surface.
  let box: Oklch = { l: clamp(t1.l, 0.46, 0.74), c: clamp(t1.c, 0.02, 0.17), h: t1.h }
  // A neutral grey's hue is rounding noise; give it a deliberate cool steel cast
  // instead of whatever tint the noise points at.
  if (t1.c < 0.02) box = { ...box, c: 0.015, h: 250 }
  // Colorless has no hue of its own, so it borrows a whisper of the art's —
  // a Lugia box and a Snorlax box should not be the same grey. (Metal keeps
  // its steel: that is a colour, and the art goes on the highlights instead.)
  if (types[0] === 'Colorless' && artUsable) box = { ...box, c: 0.03, h: artUsable.h }
  // Only the genuinely pale boxes (Lightning, Colorless, Fairy) take dark ink.
  const light = box.l > 0.72

  // ACCENTS — the deck's OTHER colours: the second energy type, then the main
  // attacker's art. A candidate is skipped if it would vanish into the box
  // (within 30° of its hue) or turn to mud: on a pale box the accents are
  // printed dark, and a dark orange or yellow is brown. With no usable
  // candidate the accent goes tonal — deeper shades on a pale box, a pale
  // glow on a strong one.
  const muddy = (h: number) => light && h >= 25 && h <= 115
  const usable = (h: number) => Math.abs(hueDelta(h, box.h)) >= 30 && !muddy(h)
  const candidates = [t2?.h, artUsable?.h].filter((h): h is number => h !== undefined && usable(h))
  const tonalDeep: Oklch = { l: box.l - 0.24, c: Math.min(0.17, Math.max(0.04, box.c * 1.5)), h: box.h }
  const accent: Oklch =
    candidates.length > 0
      ? { l: light ? 0.5 : 0.78, c: 0.14, h: candidates[0] }
      : light
        ? tonalDeep
        : { l: 0.9, c: 0.07, h: box.h }
  const second = candidates.find((h) => Math.abs(hueDelta(h, accent.h)) >= 25)
  const accent2: Oklch =
    second !== undefined
      ? { l: light ? 0.44 : 0.7, c: 0.14, h: second }
      : light
        ? { l: box.l - 0.12, c: Math.min(0.17, box.c * 1.25), h: box.h }
        : { l: 0.66, c: Math.min(0.12, Math.max(accent.c, 0.06)), h: accent.h }

  // STUDIO — a dark, nearly neutral sweep lit by a coloured key light. The
  // light takes the art's hue (the cards are lit in their own colours); the
  // wall only a trace of it, because a dark wall with real chroma reads as
  // brown for every warm hue.
  // (box.h, not t1.h: a neutral type's own hue is noise; the box has a chosen one.)
  const hb = artUsable ? artUsable.h : box.h
  const cb = artUsable ? clamp(artUsable.c * 0.3, 0.015, 0.035) : clamp(t1.c * 0.25, 0.01, 0.03)
  const keyC = artUsable ? clamp(artUsable.c * 1.1, 0.1, 0.16) : clamp(t1.c, 0.04, 0.13)

  // GRADIENT MAPS for the generated artwork. Stops must climb in lightness or
  // the map solarises; the box's run from a deep shadow through the box colour
  // to its highlight (the accent when the accent is the lighter colour, the
  // box's own light tint when it is not).
  const shadow: Oklch = { l: clamp(box.l - 0.34, 0.1, 0.3), c: box.c * 0.85, h: box.h }
  const highlight: Oklch = accent.l > box.l ? accent : { l: Math.min(0.92, box.l + 0.16), c: box.c * 0.7, h: box.h }
  const shine: Oklch = { l: Math.min(0.97, Math.max(highlight.l + 0.06, 0.9)), c: Math.min(highlight.c, 0.05), h: highlight.h }
  const boxMap = [shadow, { l: box.l - 0.15, c: box.c * 0.95, h: box.h }, box, highlight, shine]
    .sort((a, b) => a.l - b.l)
    .map(hex)
  const backdropMap = [
    { l: 0.1, c: cb * 0.5, h: hb },
    { l: 0.24, c: cb, h: hb },
    { l: 0.42, c: Math.min(0.09, keyC * 0.7), h: hb },
    { l: 0.7, c: keyC, h: hb },
    { l: 0.88, c: keyC * 0.4, h: hb },
  ].map(hex)

  return {
    wall: hex({ l: 0.3, c: cb, h: hb }),
    wallLow: hex({ l: 0.25, c: cb * 0.9, h: hb }),
    floor: hex({ l: 0.23, c: cb * 0.8, h: hb }),
    floorLow: hex({ l: 0.16, c: cb * 0.6, h: hb }),
    key: hex({ l: 0.64, c: keyC, h: hb }),
    box: hex(box),
    boxDeep: hex({ l: box.l - 0.16, c: box.c * 0.95, h: box.h }),
    boxLight: hex({ l: Math.min(0.93, box.l + 0.14), c: box.c * 0.7, h: box.h }),
    band: hex({ l: 0.2, c: Math.min(box.c, 0.035), h: box.h }),
    accent: hex(accent),
    accent2: hex(accent2),
    boxMap,
    backdropMap,
  }
}

// ── Style and art ────────────────────────────────────────────────────────────

/**
 * How the deck plays (see DeckStyle). Checked in this order, so a single-prize
 * stall deck is control and a rule-box Stage 2 hitting for 200 is power.
 */
export function deckStyle(
  rows: readonly ArtCardRow[],
  featured: readonly Candidate[],
  facts: ReadonlyMap<string, ArtCardFacts>,
): DeckStyle {
  const energyCards = rows.filter((r) => r.section === 'energy').reduce((n, r) => n + r.quantity, 0)
  const pokemon = rows.some((r) => r.section === 'pokemon')
  if (!pokemon || energyCards <= 4) return 'control'
  if (featured.length === 0 || featured.every((c) => ruleBoxWeight(c.name) <= 1.15)) return 'swarm'
  const main = featured[0]
  const f = facts.get(main.cardId)
  const best = f ? Math.max(0, ...f.attacks.map(attackValue)) : 0
  if (ruleBoxWeight(main.name) > 1.15 && best >= 200) return 'power'
  if (main.stage?.replace(/\s+/g, '').toLowerCase() === 'stage2') return 'engine'
  return 'balanced'
}

/** Variants per family in the art library (tools/deck-art/library.mjs). */
export const BOX_ART_VARIANTS = ['a', 'b', 'c'] as const
export const BACKDROP_VARIANTS = ['a', 'b', 'c', 'd'] as const

/**
 * The studio each style is shot in: a spotlight for the heavy hitters,
 * patterned (gobo) light for evolution engines, a calm painted canvas for
 * control, a field of bokeh for single-prize swarms, a plain sweep otherwise.
 */
export const STUDIO_FOR_STYLE: Record<DeckStyle, string> = {
  power: 'spotlight',
  engine: 'gobo',
  control: 'canvas',
  swarm: 'bokeh',
  balanced: 'sweep',
}

/**
 * The deck's two pieces of generated art. The FAMILY comes from the deck (its
 * leading energy type for the box, its style for the studio); the VARIANT from
 * the deck id's hash, so two Fire decks print different Fire panels but each
 * keeps its own for life.
 */
export function pickArt(deckId: string, type: EnergyType, style: DeckStyle): { box: string; backdrop: string } {
  const bv = BOX_ART_VARIANTS[hashString(`${deckId}:box`) % BOX_ART_VARIANTS.length]
  const sv = BACKDROP_VARIANTS[hashString(`${deckId}:studio`) % BACKDROP_VARIANTS.length]
  return { box: `box-${type.toLowerCase()}-${bv}`, backdrop: `backdrop-${STUDIO_FOR_STYLE[style]}-${sv}` }
}

// ── The whole spec ───────────────────────────────────────────────────────────

export interface DeriveInput {
  deckId: string
  /** the deck's own name: a Pokémon it names is featured first (see pickFeatured) */
  deckName?: string | null
  glcType?: string | null
  rows: readonly ArtCardRow[]
  strategyMd?: string | null
  /** keyed by cardId; any subset (a failed lookup simply isn't here) */
  facts: ReadonlyMap<string, ArtCardFacts>
  /** colour sampled from the main attacker's art, if it could be read */
  artSwatch?: Oklch | null
}

/**
 * The candidates whose catalog facts the pick still needs (see
 * unresolvedCandidates). Empty means the featured cards are final.
 */
export function factsStillNeeded(input: Pick<DeriveInput, 'rows' | 'strategyMd' | 'deckName' | 'facts'>): Candidate[] {
  const candidates = rankCandidates(input.rows, input.strategyMd, input.deckName)
  return unresolvedCandidates(scoreCandidates(candidates, input.facts, energyCardWeights(input.rows)))
}

export function deriveDeckArt(input: DeriveInput): DeckArtSpec {
  const candidates = rankCandidates(input.rows, input.strategyMd, input.deckName)
  const deckEnergy = energyCardWeights(input.rows)
  const scored = scoreCandidates(candidates, input.facts, deckEnergy)
  const featured = pickFeatured(scored)
  // The colours and the style are the attackers' business: a support's attack
  // cost is no more the deck's colour than any other tech's.
  const attackers = featured.filter((c) => c.as === 'attacker')
  const types = deriveTypes(deckEnergy, attackers, input.facts, input.glcType)
  const swatch = input.artSwatch ? quantizeSwatch(input.artSwatch) : null
  const style = deckStyle(input.rows, attackers, input.facts)
  return {
    v: DERIVE_VERSION,
    featured: featured.map((c) => ({ cardId: c.cardId, name: c.name, low: c.images.low, high: c.images.high, role: c.as })),
    types,
    palette: derivePalette(types, swatch),
    style,
    art: pickArt(input.deckId, types[0] ?? 'Colorless', style),
    provisional: false,
  }
}

/**
 * What a tile shows before anything about its cards is known: the plain box
 * in the GLC type's colours if the deck declares one, else in a quiet
 * neutral, with no artwork yet (so nothing is fetched for a deck that is
 * about to be re-dressed). An EMPTY deck keeps this for good, but gets the
 * Colorless panel and a plain sweep in neutral tones — finished, not blank.
 */
export function provisionalDeckArt(deckId: string, glcType?: string | null, empty = false): DeckArtSpec {
  const t = normalizeType(glcType)
  const types: EnergyType[] = t ? [t] : []
  const palette = t ? derivePalette(types, null) : NEUTRAL_PALETTE
  const art = empty ? pickArt(deckId, t ?? 'Colorless', 'balanced') : { box: null, backdrop: null }
  return { v: DERIVE_VERSION, featured: [], types, palette, style: 'balanced', art, provisional: true }
}

/** Unopened stock: warm stone, matching the app's surfaces. */
export const NEUTRAL_PALETTE: DeckArtPalette = {
  wall: '#3a3532',
  wallLow: '#2f2b28',
  floor: '#292523',
  floorLow: '#1f1c1a',
  key: '#6b625b',
  box: '#6f6760',
  boxDeep: '#4c4541',
  boxLight: '#8d847c',
  band: '#2a2624',
  accent: '#857c74',
  accent2: '#5f5752',
  boxMap: ['#1f1c1a', '#4c4541', '#6f6760', '#8d847c', '#cfc8c0'],
  backdropMap: ['#141211', '#2a2624', '#433d39', '#6b625b', '#a39890'],
}
