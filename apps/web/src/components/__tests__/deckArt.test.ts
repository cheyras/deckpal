// The deck-box art's rulebook (components/deckArt/derive.ts) and its colour
// maths. Pure functions, so these run in the plain node suite.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DERIVE_VERSION,
  SCALING_FLOOR,
  attackValue,
  costSymbols,
  damageValue,
  deriveDeckArt,
  factsStillNeeded,
  FACTS_FOR_TOP,
  derivePalette,
  energyTypeFromName,
  hashString,
  isEngine,
  SUPPORT_MIN_COPIES,
  mentionCount,
  provisionalDeckArt,
  quantizeSwatch,
  rankCandidates,
  titleSpan,
  assignTitles,
  TYPE_COLORS,
  type ArtCardFacts,
  type ArtCardRow,
  type DeckArtSpec,
} from '../deckArt/derive'
import { contrastRatio, hexToOklch, hexToRgb, hueDelta, oklchToHex, oklchToRgb, rgbToOklch } from '../deckArt/color'
import { dominantColor } from '../deckArt/swatch'
import { artKey, clearSpecs, pruneSpecs, readSpec, resetSpecCacheForTests, writeSpec } from '../deckArt/store'

// ── fixtures ─────────────────────────────────────────────────────────────────

let n = 0
function row(name: string, quantity: number, section: ArtCardRow['section'], stage: string | null = null, cardId?: string): ArtCardRow {
  const id = cardId ?? `t-${++n}`
  return { cardId: id, name, quantity, section, stage, images: { low: `/deckpal/images/en/x/y/${id}/low.webp`, high: `/deckpal/images/en/x/y/${id}/high.webp` } }
}
/** The featured cards as `name` (attackers) and `name (support)`. */
const featuredOf = (spec: DeckArtSpec) => spec.featured.map((c) => (c.role === 'support' ? `${c.name} (support)` : c.name))
const facts = (types: string[], attacks: [string | null, string | null][], evolvesFrom: string | null = null, abilities = 0): ArtCardFacts => ({
  types,
  evolvesFrom,
  attacks: attacks.map(([cost, damage]) => ({ cost, damage })),
  abilities: Array.from({ length: abilities }, () => ({})),
})

/** Charizard ex / Pidgeot ex, the archetype every rule below has to get right. */
function charizardDeck() {
  const rows = [
    row('Charmander', 3, 'pokemon', 'Basic', 'charmander'),
    row('Charmeleon', 1, 'pokemon', 'Stage1', 'charmeleon'),
    row('Charizard ex', 2, 'pokemon', 'Stage2', 'charizard-a'),
    row('Charizard ex', 1, 'pokemon', 'Stage2', 'charizard-b'),
    row('Pidgey', 2, 'pokemon', 'Basic', 'pidgey'),
    row('Pidgeot ex', 2, 'pokemon', 'Stage2', 'pidgeot'),
    row('Fezandipiti ex', 1, 'pokemon', 'Basic', 'fez'),
    row("Professor's Research", 4, 'trainer'),
    row('Rare Candy', 4, 'trainer'),
    row('Fire Energy', 6, 'energy'),
    row('Jet Energy', 2, 'energy'),
  ]
  const f = new Map<string, ArtCardFacts>([
    ['charizard-a', facts(['Darkness'], [['Fire,Fire', '180+']], 'Charmeleon', 1)],
    ['pidgeot', facts(['Colorless'], [['Colorless,Colorless', '120']], 'Pidgeotto', 1)],
    ['charmander', facts(['Fire'], [['Fire', '30']])],
    ['charmeleon', facts(['Fire'], [['Fire,Colorless', '50']], 'Charmander')],
  ])
  return { rows, facts: f }
}

// ── reading the deck ─────────────────────────────────────────────────────────

test('energy cards name their type in words; untyped special energy says nothing', () => {
  assert.equal(energyTypeFromName('Fire Energy'), 'Fire')
  assert.equal(energyTypeFromName('Basic Darkness Energy'), 'Darkness')
  assert.equal(energyTypeFromName('Hiding Darkness Energy'), 'Darkness')
  assert.equal(energyTypeFromName('Jet Energy'), null)
  assert.equal(energyTypeFromName('Luminous Energy'), null)
  assert.equal(energyTypeFromName('Double Turbo Energy'), null)
})

test('attack costs parse from the API string and from an array', () => {
  assert.deepEqual(costSymbols('Fire,Fire'), ['Fire', 'Fire'])
  assert.deepEqual(costSymbols(['Lightning', 'Fighting', 'Colorless']), ['Lightning', 'Fighting', 'Colorless'])
  assert.deepEqual(costSymbols(null), [])
  assert.deepEqual(costSymbols(''), [])
})

test('printed damage becomes comparable: + and × modifiers scale up, blanks are 0', () => {
  assert.equal(damageValue('30'), 30)
  assert.equal(damageValue('180+'), 225)
  assert.equal(damageValue('70×'), 175)
  assert.equal(damageValue(''), 0)
  assert.equal(damageValue(null), 0)
})

test('printings of one Pokémon fold into one candidate, represented by the most-played print', () => {
  const c = rankCandidates(charizardDeck().rows)
  const zard = c.find((x) => x.name === 'Charizard ex')!
  assert.equal(zard.copies, 3)
  assert.equal(zard.cardId, 'charizard-a')
  assert.equal(c.filter((x) => x.name === 'Charizard ex').length, 1)
  assert.ok(!c.some((x) => x.name === 'Rare Candy'), 'trainers are never candidates')
})

test('a strategy guide that keeps naming a card raises it', () => {
  assert.equal(mentionCount('Charizard ex', 'Set up Charizard ex early. charizard ex hits hard; Charizard exists.'), 2)
  const md = 'Pidgeot ex finds pieces. Pidgeot ex. Pidgeot ex. Pidgeot ex. Pidgeot ex.'
  const plain = rankCandidates(charizardDeck().rows)
  const guided = rankCandidates(charizardDeck().rows, md)
  const score = (cs: typeof plain, name: string) => cs.find((x) => x.name === name)!.preScore
  assert.ok(score(guided, 'Pidgeot ex') > score(plain, 'Pidgeot ex'))
})

// ── featured Pokémon ─────────────────────────────────────────────────────────

test('Charizard ex / Pidgeot ex: the attacker leads, the engine that searches for it is the support, never the basics', () => {
  const { rows, facts: f } = charizardDeck()
  const spec = deriveDeckArt({ deckId: 'd1', rows, facts: f })
  // Pidgeot ex has as many copies and a 120 attack, but pays Colorless for it;
  // Charizard ex's 180+ is paid in the Fire the deck actually plays. Pidgeot
  // ex is an engine, so it never takes the attacker's slot — it is the
  // support. The one-copy Fezandipiti ex is a tech, not the support.
  assert.deepEqual(featuredOf(spec), ['Charizard ex', 'Pidgeot ex (support)'])
  assert.deepEqual(spec.types, ['Fire'], 'Tera Charizard is Darkness-typed but the deck plays and pays Fire')
  assert.equal(spec.style, 'power', 'a rule-box Stage 2 hitting for 180+ (225 scaled) is a power deck')
  assert.match(spec.art.box!, /^box-fire-[abc]$/)
  assert.match(spec.art.backdrop!, /^backdrop-spotlight-[abcd]$/)
})

test('two real attackers share the box', () => {
  const rows = [row('Miraidon ex', 3, 'pokemon', 'Basic', 'mir'), row('Iron Hands ex', 2, 'pokemon', 'Basic', 'ih'), row('Squawkabilly ex', 1, 'pokemon', 'Basic', 'sq'), row('Lightning Energy', 10, 'energy')]
  const f = new Map([
    ['mir', facts(['Lightning'], [['Lightning,Lightning,Colorless', '220']], null, 1)],
    ['ih', facts(['Lightning'], [['Lightning,Lightning,Colorless', '160'], ['Lightning,Lightning,Colorless,Colorless', '120']])],
    ['sq', facts(['Colorless'], [['Colorless', '20']], null, 1)],
  ])
  const spec = deriveDeckArt({ deckId: 'm', rows, facts: f })
  // The one-copy Squawkabilly ex draws, but a single copy is a tech: no support, the box stays at two.
  assert.deepEqual(featuredOf(spec), ['Miraidon ex', 'Iron Hands ex'])
  assert.ok(spec.featured.every((c) => c.role === 'attacker'))
  assert.deepEqual(spec.types, ['Lightning'])
})

test('a 3-3 line whose attack prints no damage still leads a one-copy 200-damage tech', () => {
  const rows = [
    row('Regidrago V', 3, 'pokemon', 'Basic', 'rv'),
    row('Regidrago VSTAR', 3, 'pokemon', 'VSTAR', 'rvs'),
    row('Dragapult ex', 1, 'pokemon', 'Stage2', 'dp'),
    row('Grass Energy', 6, 'energy'),
    row('Fire Energy', 3, 'energy'),
  ]
  const f = new Map([
    ['rvs', facts(['Dragon'], [['Grass,Grass,Fire', null]], 'Regidrago V')],
    ['dp', facts(['Dragon'], [['Colorless', '70'], ['Fire,Psychic', '200']], 'Drakloak')],
  ])
  assert.equal(deriveDeckArt({ deckId: 'rd', rows, facts: f }).featured[0].name, 'Regidrago VSTAR')
})

test('a pre-evolution is never featured over its own evolved line, however many copies', () => {
  const rows = [row('Ralts', 4, 'pokemon', 'Basic', 'ralts'), row('Kirlia', 3, 'pokemon', 'Stage1', 'kirlia'), row('Gardevoir ex', 2, 'pokemon', 'Stage2', 'garde'), row('Psychic Energy', 7, 'energy')]
  const f = new Map([
    ['garde', facts(['Psychic'], [['Psychic,Psychic,Colorless', '190']], 'Kirlia', 1)],
    ['kirlia', facts(['Psychic'], [['Colorless,Colorless', '20']], 'Ralts', 1)],
    ['ralts', facts(['Psychic'], [['Psychic', '10']])],
  ])
  const spec = deriveDeckArt({ deckId: 'g', rows, facts: f })
  assert.deepEqual(spec.featured.map((c) => c.name), ['Gardevoir ex'])
  assert.deepEqual(spec.types, ['Psychic'])
})

test('an Ability engine with no real attack loses to the attacker even with more copies', () => {
  const rows = [
    row('Bidoof', 4, 'pokemon', 'Basic', 'bidoof'),
    row('Bibarel', 4, 'pokemon', 'Stage1', 'bibarel'),
    row('Raging Bolt ex', 3, 'pokemon', 'Basic', 'bolt'),
    row('Lightning Energy', 4, 'energy'),
    row('Fighting Energy', 4, 'energy'),
    row('Grass Energy', 5, 'energy'),
  ]
  const f = new Map([
    ['bibarel', facts(['Colorless'], [['Colorless,Colorless,Colorless', '60']], 'Bidoof', 1)],
    ['bolt', facts(['Dragon'], [['Colorless', null], ['Lightning,Fighting', '70×']])],
    ['bidoof', facts(['Colorless'], [['Colorless', '20']])],
  ])
  const spec = deriveDeckArt({ deckId: 'rb', rows, facts: f })
  assert.deepEqual(featuredOf(spec), ['Raging Bolt ex', 'Bibarel (support)'])
  assert.ok(!spec.featured.some((c) => c.name === 'Bidoof'))
  // Grass leads on card count, but Lightning and Fighting are what the attacker
  // pays — and the support's Colorless attack adds nothing.
  assert.deepEqual(spec.types, ['Lightning', 'Fighting', 'Grass'])
})

test("a one-copy tech's attack cost does not add a type to the box", () => {
  const rows = [row('Lugia V', 3, 'pokemon', 'Basic', 'lv'), row('Lugia VSTAR', 3, 'pokemon', 'VSTAR', 'lvs'), row('Lumineon V', 1, 'pokemon', 'Basic', 'lum'), row('Jet Energy', 4, 'energy')]
  const f = new Map([
    ['lvs', facts(['Colorless'], [['Colorless,Colorless,Colorless,Colorless', '220']], 'Lugia V')],
    ['lum', facts(['Water'], [['Water,Colorless,Colorless', '120']], null, 1)],
  ])
  assert.deepEqual(deriveDeckArt({ deckId: 'l2', rows, facts: f }).types, ['Colorless'])
})

test('a deck that pays only Colorless shows Colorless', () => {
  const rows = [row('Lugia V', 3, 'pokemon', 'Basic', 'lv'), row('Lugia VSTAR', 3, 'pokemon', 'VSTAR', 'lvs'), row('Double Turbo Energy', 4, 'energy')]
  const f = new Map([['lvs', facts(['Colorless'], [['Colorless,Colorless,Colorless,Colorless', '220']], 'Lugia V')]])
  const spec = deriveDeckArt({ deckId: 'l', rows, facts: f })
  assert.deepEqual(spec.featured.map((c) => c.name), ['Lugia VSTAR'])
  assert.deepEqual(spec.types, ['Colorless'])
})

test("a GLC deck's declared type always leads its energy types", () => {
  const rows = [row('Charmander', 1, 'pokemon', 'Basic', 'c1'), row('Fire Energy', 1, 'energy'), row('Water Energy', 9, 'energy')]
  const spec = deriveDeckArt({ deckId: 'glc', glcType: 'Fire', rows, facts: new Map() })
  assert.equal(spec.types[0], 'Fire')
})

test('missing catalog facts degrade to the row-only order, never to nothing', () => {
  const { rows } = charizardDeck()
  const spec = deriveDeckArt({ deckId: 'nofacts', rows, facts: new Map() })
  assert.ok(spec.featured.length >= 1)
  assert.ok(spec.featured.every((c) => !/^(Charmander|Pidgey)$/.test(c.name)) || spec.featured[0].name === 'Charizard ex')
  assert.deepEqual(spec.types, ['Fire'])
})

test('a deck with no Pokémon features nothing and still has a palette', () => {
  const spec = deriveDeckArt({ deckId: 'trainers', rows: [row('Nest Ball', 4, 'trainer')], facts: new Map() })
  assert.deepEqual(spec.featured, [])
  assert.deepEqual(spec.types, [])
  for (const v of Object.values(spec.palette).flat()) assert.match(v, /^#[0-9a-f]{6}$/)
})

// ── determinism ──────────────────────────────────────────────────────────────

test('the same deck always derives the same art; another deck id only moves the variants', () => {
  const { rows, facts: f } = charizardDeck()
  const swatch = { l: 0.55, c: 0.14, h: 40 }
  const a = deriveDeckArt({ deckId: 'same', rows, facts: f, artSwatch: swatch })
  const b = deriveDeckArt({ deckId: 'same', rows: [...rows].reverse(), facts: new Map([...f].reverse()), artSwatch: swatch })
  assert.deepEqual(a, b, 'row order and fact order must not matter')
  const c = deriveDeckArt({ deckId: 'other', rows, facts: f, artSwatch: swatch })
  assert.deepEqual(c.featured, a.featured)
  assert.deepEqual(c.palette, a.palette)
  assert.equal(c.style, a.style)
  assert.equal(c.art.box!.slice(0, -1), a.art.box!.slice(0, -1), 'same family')
  // Across many ids every variant of the family turns up: decks of one type still differ.
  const boxes = new Set(Array.from({ length: 40 }, (_, i) => deriveDeckArt({ deckId: `d${i}`, rows, facts: f, artSwatch: swatch }).art.box))
  assert.equal(boxes.size, 3)
  assert.equal(a.v, DERIVE_VERSION)
  assert.equal(hashString('abc'), hashString('abc'))
})

test('art swatches snap to a coarse grid, so two decoders agree on the colour', () => {
  const a = quantizeSwatch({ l: 0.612, c: 0.124, h: 41 })
  const b = quantizeSwatch({ l: 0.605, c: 0.118, h: 44 })
  assert.deepEqual(a, b)
})

test('the provisional box: neutral for a plain deck, typed for a GLC deck, never featured', () => {
  const plain = provisionalDeckArt('p')
  assert.equal(plain.provisional, true)
  assert.deepEqual(plain.featured, [])
  const glc = provisionalDeckArt('p', 'Water')
  assert.deepEqual(glc.types, ['Water'])
  assert.deepEqual(glc.art, { box: null, backdrop: null }, 'nothing is fetched for a deck about to be re-dressed')
  const empty = provisionalDeckArt('e', null, true)
  assert.match(empty.art.box!, /^box-colorless-/)
  assert.match(empty.art.backdrop!, /^backdrop-sweep-/)
})

// ── palette ──────────────────────────────────────────────────────────────────

test('the box takes the leading type; the studio takes the art', () => {
  const fire = hexToOklch(TYPE_COLORS.Fire)
  const p = derivePalette(['Fire', 'Psychic'], { l: 0.6, c: 0.12, h: 300 })
  assert.ok(Math.abs(hueDelta(hexToOklch(p.box).h, fire.h)) < 8, 'box hue follows Fire')
  assert.ok(Math.abs(hueDelta(hexToOklch(p.wall).h, 300)) < 12, 'wall hue follows the art')
  // The studio stays dark so the page stays calm.
  assert.ok(hexToOklch(p.wall).l < 0.4 && hexToOklch(p.floorLow).l < 0.22)
})

test('a near-neutral type borrows a little of the art hue so grey boxes differ', () => {
  const a = derivePalette(['Colorless'], { l: 0.6, c: 0.12, h: 240 })
  const b = derivePalette(['Colorless'], { l: 0.6, c: 0.12, h: 30 })
  assert.notEqual(a.box, b.box)
})

test('energy icons sit on a band dark enough to read every type colour against', () => {
  for (const t of ['Fire', 'Water', 'Lightning', 'Darkness', 'Colorless', 'Metal'] as const) {
    const p = derivePalette([t], null)
    assert.ok(contrastRatio(hexToRgb(p.band), hexToRgb('#ffffff')) > 10, `${t} band too light`)
  }
})

test('gradient maps climb in lightness for every type, or the artwork would solarise', () => {
  const types = ['Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Fairy', 'Dragon', 'Colorless'] as const
  for (const t of types) {
    for (const art of [null, { l: 0.6, c: 0.14, h: 300 }, { l: 0.6, c: 0.14, h: 60 }]) {
      const p = derivePalette([t], art)
      for (const map of [p.boxMap, p.backdropMap]) {
        const ls = map.map((h) => hexToOklch(h).l)
        for (let i = 1; i < ls.length; i++) assert.ok(ls[i] >= ls[i - 1] - 0.01, `${t} map not monotonic: ${map.join(' ')}`)
        assert.ok(ls[0] < 0.35 && ls[ls.length - 1] > 0.6, `${t} map lacks range`)
      }
    }
  }
})

// ── colour maths ─────────────────────────────────────────────────────────────

test('OKLCH round-trips sRGB and gamut-maps by chroma only', () => {
  for (const hex of ['#e2622f', '#3d8fd8', '#efc11a', '#1c1917', '#ffffff']) {
    assert.equal(oklchToHex(hexToOklch(hex)), hex)
  }
  const wild = oklchToRgb({ l: 0.7, c: 0.4, h: 140 })
  for (const ch of [wild.r, wild.g, wild.b]) assert.ok(ch >= 0 && ch <= 255)
  const back = rgbToOklch(wild)
  assert.ok(Math.abs(back.l - 0.7) < 0.02, 'lightness kept')
  assert.ok(Math.abs(hueDelta(back.h, 140)) < 6, 'hue kept')
})

test('the art sampler finds the dominant vivid colour and ignores greys', () => {
  const px: number[] = []
  for (let i = 0; i < 200; i++) px.push(220, 90, 40, 255) // orange
  for (let i = 0; i < 120; i++) px.push(128, 128, 128, 255) // grey
  for (let i = 0; i < 40; i++) px.push(40, 90, 220, 255) // a little blue
  const c = dominantColor(px)!
  assert.ok(c && Math.abs(hueDelta(c.h, rgbToOklch({ r: 220, g: 90, b: 40 }).h)) < 10)
  assert.equal(dominantColor(Array.from({ length: 400 }, (_, i) => (i % 4 === 3 ? 255 : 120))), null)
})

// ── cache ────────────────────────────────────────────────────────────────────

test('cached specs are keyed by deck state and pruned with the deck list', () => {
  resetSpecCacheForTests()
  const deck = { version: 3, updatedAt: '2026-11-27T00:00:00Z', totalCount: 60 }
  const k = artKey(deck)
  assert.notEqual(artKey({ ...deck, version: 4 }), k)
  assert.notEqual(artKey({ ...deck, totalCount: 59 }), k)
  assert.notEqual(artKey({ ...deck, name: 'Renamed' }), k, 'a rename can change the featured Pokémon')
  const spec = provisionalDeckArt('a')
  writeSpec('a', k, spec)
  assert.deepEqual(readSpec('a', k), spec)
  assert.equal(readSpec('a', artKey({ ...deck, version: 4 })), null, 'an edited deck re-derives')
  pruneSpecs(new Set(['b']))
  assert.equal(readSpec('a', k), null)
  writeSpec('b', k, spec)
  clearSpecs()
  assert.equal(readSpec('b', k), null, 'sign-out forgets every deck')
})

// ── featured Pokémon: the owner's 2026-12-06 review ──────────────────────────

const ability = (effect: string) => ({ effect })
const factsWith = (
  types: string[],
  attacks: [string | null, string | null, string?][],
  evolvesFrom: string | null,
  abilities: { effect: string }[],
): ArtCardFacts => ({ types, evolvesFrom, attacks: attacks.map(([cost, damage, effect]) => ({ cost, damage, effect: effect ?? null })), abilities })

const RUN_AWAY_DRAW = ability('Once during your turn, you may draw 3 cards. If you drew any cards in this way, shuffle this Pokémon and all attached cards into your deck.')
const HIDE_N_SNEAK = ability("As long as this Pokémon is on your Bench, prevent all effects of attacks used by your opponent's Pokémon done to this Pokémon.")

/** A Hide 'n' Sneak list: Dhelmise hits, Banette and Sinistcha are the Hide 'n' Sneak bodies, Dudunsparce draws. */
function hideNSneak() {
  const rows = [
    row('Dhelmise', 4, 'pokemon', 'Basic', 'dhelmise'),
    row('Shuppet', 4, 'pokemon', 'Basic', 'shuppet'),
    row('Banette', 3, 'pokemon', 'Stage1', 'banette'),
    row('Dunsparce', 4, 'pokemon', 'Basic', 'dunsparce'),
    row('Dudunsparce', 4, 'pokemon', 'Stage1', 'dudunsparce'),
    row('Fezandipiti ex', 1, 'pokemon', 'Basic', 'fez'),
    row('Psychic Energy', 8, 'energy'),
  ]
  const f = new Map<string, ArtCardFacts>([
    ['dhelmise', factsWith(['Psychic'], [['Psychic', '30+', "If you have 4 or more Pokémon that have the Hide 'n' Sneak Ability in your discard pile, this attack does 140 more damage."]], null, [])],
    ['banette', factsWith(['Psychic'], [['Psychic', '80']], 'Shuppet', [HIDE_N_SNEAK])],
    ['shuppet', factsWith(['Psychic'], [['Psychic', '10']], null, [HIDE_N_SNEAK])],
    ['dudunsparce', factsWith(['Colorless'], [['Colorless,Colorless,Colorless', '90']], 'Dunsparce', [RUN_AWAY_DRAW])],
    ['dunsparce', factsWith(['Colorless'], [['Colorless', '10'], ['Colorless,Colorless', '30']], null, [])],
    ['fez', factsWith(['Darkness'], [['Colorless,Colorless,Colorless', null, "This attack does 100 damage to 1 of your opponent's Pokémon."]], null, [ability('Once during your turn, if any of your Pokémon were Knocked Out …, you may draw 3 cards.')])],
  ])
  return { rows, facts: f }
}

test("a scaling attack counts as what it grows to; a no-number attack that places damage still counts", () => {
  assert.equal(attackValue({ cost: 'Psychic', damage: '30+', effect: 'If … this attack does 140 more damage.' }), 170)
  assert.equal(attackValue({ cost: 'Fighting', damage: '10+', effect: 'This attack does 30 more damage for each Energy attached.' }), SCALING_FLOOR)
  assert.equal(attackValue({ cost: 'Psychic', damage: null, effect: "Place 2 damage counters on your opponent's Active Pokémon for each card in your hand." }), SCALING_FLOOR)
  assert.equal(attackValue({ cost: 'Colorless', damage: null, effect: 'Search your deck for a card and put it into your hand.' }), 0)
  assert.equal(attackValue({ cost: 'Colorless', damage: '90', effect: null }), 90)
})

test('an engine is an activated Ability with a flat, small attack; a passive Ability or a big or scaling attack is not', () => {
  assert.equal(isEngine(hideNSneak().facts.get('dudunsparce')!), true, 'Run Away Draw + a flat 90')
  assert.equal(isEngine(hideNSneak().facts.get('fez')!), true, 'Flip the Script + a 100 snipe')
  assert.equal(isEngine(hideNSneak().facts.get('banette')!), false, "Hide 'n' Sneak is passive")
  assert.equal(isEngine(factsWith(['Darkness'], [['Darkness,Darkness', '160']], 'Haunter', [ability('Whenever your opponent attaches an Energy card …, put 2 damage counters on that Pokémon.')])), false, "Gengar ex's Gnawing Curse is passive")
  assert.equal(isEngine(factsWith(['Psychic'], [['Psychic', null, "Place 2 damage counters on your opponent's Active Pokémon for each card in your hand."]], 'Kadabra', [ability('Once during your turn, when you play this Pokémon from your hand to evolve 1 of your Pokémon, you may draw 3 cards.')])), false, "Alakazam's attack scales")
  assert.equal(isEngine(factsWith(['Lightning'], [['Lightning,Lightning,Colorless', '220']], null, [ability('Once during your turn, you may search your deck …')])), false, 'Miraidon ex hits for 220')
})

test("the deck's name names its attackers, in order, and is matched the way players write it", () => {
  assert.deepEqual(titleSpan('Gengar ex', 'Gengar ex / Bastiodon'), { start: 0, len: 9 })
  assert.deepEqual(titleSpan('Bastiodon', 'Gengar ex / Bastiodon'), { start: 12, len: 9 })
  assert.deepEqual(titleSpan('Dhelmise', "Hide 'n' Sneak (Dhelmise)"), { start: 16, len: 8 })
  assert.ok(titleSpan('Mega Lucario ex', 'Lucario Dudunsparce'))
  assert.ok(titleSpan("Cynthia's Roserade", "Cynthia's Garchomp ex / Roserade"))
  assert.ok(titleSpan('Hisuian Zoroark', 'Zoroark box'))
  assert.equal(titleSpan('Pidgeot ex', 'Pidgeotto toolbox'), null, 'whole words only')
  assert.equal(titleSpan('Dudunsparce', 'Fox Storm'), null)
  assert.equal(titleSpan('Gengar ex', null), null)
})

test("Hide 'n' Sneak (Dhelmise): Dhelmise first, then a real attacker — the Dudunsparce that draws only as support", () => {
  const { rows, facts: f } = hideNSneak()
  const spec = deriveDeckArt({ deckId: 'hns', deckName: "Hide 'n' Sneak (Dhelmise)", rows, facts: f })
  assert.deepEqual(featuredOf(spec), ['Dhelmise', 'Banette', 'Dudunsparce (support)'])
  // Unnamed, the draw engine still never takes an attacker's slot, however many copies it has.
  const plain = deriveDeckArt({ deckId: 'hns', rows, facts: f })
  const attackers = plain.featured.filter((c) => c.role === 'attacker')
  assert.ok(!attackers.some((c) => /Dudunsparce|Dunsparce|Fezandipiti|Shuppet/.test(c.name)), featuredOf(plain).join(', '))
  assert.ok(attackers.some((c) => c.name === 'Dhelmise'), 'the 170-damage attacker is on the box')
  assert.ok(!plain.featured.some((c) => /Dunsparce|Shuppet|Fezandipiti/.test(c.name)), 'never a pre-evolution, never the one-copy tech')
})

test('Gengar ex / Bastiodon: the name puts Bastiodon beside Gengar ex, and in that order', () => {
  const rows = [
    row('Gastly', 4, 'pokemon', 'Basic', 'gastly'),
    row('Haunter', 2, 'pokemon', 'Stage1', 'haunter'),
    row('Gengar ex', 3, 'pokemon', 'Stage2', 'gengar'),
    row('Shieldon', 1, 'pokemon', 'Stage1', 'shieldon'),
    row('Bastiodon', 2, 'pokemon', 'Stage2', 'bastiodon'),
    row('Munkidori', 2, 'pokemon', 'Basic', 'munki'),
    row('Darkness Energy', 8, 'energy'),
  ]
  const f = new Map<string, ArtCardFacts>([
    ['gengar', factsWith(['Darkness'], [['Darkness,Darkness', '160']], 'Haunter', [ability('Whenever your opponent attaches an Energy card from their hand to 1 of their Pokémon, put 2 damage counters on that Pokémon.')])],
    ['haunter', factsWith(['Darkness'], [['Darkness,Darkness', '30']], 'Gastly', [])],
    ['gastly', factsWith(['Darkness'], [['Darkness,Darkness', '30']], null, [])],
    ['bastiodon', factsWith(['Metal'], [['Metal,Metal,Colorless', '160']], 'Shieldon', [ability("Your opponent's Pokémon in play have no Abilities.")])],
    ['munki', factsWith(['Psychic'], [['Psychic,Colorless', '60']], null, [ability('Once during your turn, if this Pokémon has any Darkness Energy attached, you may move up to 3 damage counters …')])],
  ])
  const spec = deriveDeckArt({ deckId: 'gb', deckName: 'Gengar ex / Bastiodon', rows, facts: f })
  // Two attackers and the two-copy Munkidori that moves damage: three cards.
  assert.deepEqual(featuredOf(spec), ['Gengar ex', 'Bastiodon', 'Munkidori (support)'])
  // A Stage 2 160-damage line is a co-star even unnamed and off-colour.
  assert.deepEqual(featuredOf(deriveDeckArt({ deckId: 'gb', rows, facts: f })), ['Gengar ex', 'Bastiodon', 'Munkidori (support)'])
  // A name that mentions a support Pokémon puts it on the box as the support —
  // never in an attacker's slot, so Bastiodon keeps the co-star's.
  const sup = deriveDeckArt({ deckId: 'gb', deckName: 'Gengar ex / Munkidori', rows, facts: f })
  assert.deepEqual(featuredOf(sup), ['Gengar ex', 'Bastiodon', 'Munkidori (support)'])
  assert.deepEqual(sup.types, spec.types, "the support's attack cost does not colour the box")
})

test('a name that two prints answer to features the stronger; a pre-evolution is never featured even when named', () => {
  const { rows, facts: f } = hideNSneak()
  const spec = deriveDeckArt({ deckId: 'x', deckName: 'Shuppet / Dhelmise', rows, facts: f })
  assert.equal(spec.featured[0].name, 'Dhelmise', 'Shuppet is Banette’s pre-evolution')
})

// ── PR #441 review: unknowns, aliases ────────────────────────────────────────

/** What buildDeckArt does: the pre-score's top few, then whatever could still be featured. */
function resolveFacts(rows: ArtCardRow[], all: ReadonlyMap<string, ArtCardFacts>, deckName?: string) {
  const facts = new Map<string, ArtCardFacts>()
  for (const c of rankCandidates(rows, null, deckName).slice(0, FACTS_FOR_TOP)) {
    const f = all.get(c.cardId)
    if (f) facts.set(c.cardId, f)
  }
  const afterFirstBatch = factsStillNeeded({ rows, deckName, facts }).map((c) => c.name)
  let rounds = 0
  for (;;) {
    const need = factsStillNeeded({ rows, deckName, facts }).filter((c) => all.has(c.cardId) && !facts.has(c.cardId))
    if (need.length === 0) break
    for (const c of need) facts.set(c.cardId, all.get(c.cardId)!)
    rounds++
  }
  return { facts, afterFirstBatch, rounds, unresolved: factsStillNeeded({ rows, deckName, facts }) }
}

const DRAW = ability('Once during your turn, you may draw 2 cards.')

function supportList(withHitter: boolean) {
  const rows: ArtCardRow[] = []
  const all = new Map<string, ArtCardFacts>()
  for (let i = 1; i <= 7; i++) {
    // descending copies so the pre-score order is fixed: Helper 7 is seventh
    rows.push(row(`Helper ${i} ex`, 10 - i, 'pokemon', 'Basic', `helper${i}`))
    all.set(`helper${i}`, factsWith(['Colorless'], [['Colorless,Colorless', '30']], null, [DRAW]))
  }
  if (withHitter) {
    rows.push(row('Hitter', 1, 'pokemon', 'Basic', 'hitter'))
    all.set('hitter', factsWith(['Fighting'], [['Fighting,Colorless', '200']], null, []))
  }
  rows.push(row('Fighting Energy', 8, 'energy'))
  return { rows, all }
}

test('a card nobody has looked up is UNKNOWN, never an attacker: an all-support list is not settled by its unchecked seventh', () => {
  const { rows, all } = supportList(false)
  const { facts, afterFirstBatch, unresolved } = resolveFacts(rows, all)
  // With only the first batch's facts, the seventh support card could still be
  // the deck's attacker, so the pick is not final (and is never cached).
  assert.deepEqual(afterFirstBatch, ['Helper 7 ex'])
  assert.equal(unresolved.length, 0, 'once looked up, the pick is final')
  assert.equal(facts.size, 7)
  const spec = deriveDeckArt({ deckId: 'sup', rows, facts })
  assert.equal(spec.featured[0].name, 'Helper 1 ex', 'with no attacker at all, the strongest engine')
  assert.equal(spec.featured.length, 1, 'and no support beside it: an engine is only support to an attacker')
})

test('an attacker outside the first batch is looked up and featured, not passed over for the engines', () => {
  const { rows, all } = supportList(true)
  const { facts, afterFirstBatch, unresolved } = resolveFacts(rows, all)
  assert.ok(afterFirstBatch.includes('Hitter') || afterFirstBatch.includes('Helper 7 ex'))
  assert.equal(unresolved.length, 0)
  assert.equal(deriveDeckArt({ deckId: 'sup', rows, facts }).featured[0].name, 'Hitter')
  // Only cards that could be featured are fetched: a one-copy tech below the
  // co-star cut-off stays unknown, and the pick is still final.
  const r2 = [row('Big Hitter ex', 4, 'pokemon', 'Basic', 'big')]
  const a2 = new Map<string, ArtCardFacts>([['big', factsWith(['Fighting'], [['Fighting,Colorless', '230']], null, [])]])
  for (let i = 1; i <= 5; i++) {
    r2.push(row(`Helper ${i} ex`, 3, 'pokemon', 'Basic', `h${i}`))
    a2.set(`h${i}`, factsWith(['Colorless'], [['Colorless,Colorless', '30']], null, [DRAW]))
  }
  r2.push(row('Tech', 1, 'pokemon', 'Basic', 'tech'))
  a2.set('tech', factsWith(['Fighting'], [['Fighting', '60']], null, []))
  const res = resolveFacts(r2, a2)
  assert.deepEqual(res.afterFirstBatch, [])
  assert.equal(res.unresolved.length, 0)
  assert.ok(!res.facts.has('tech'), 'the tech was never looked up')
  assert.deepEqual(featuredOf(deriveDeckArt({ deckId: 't', rows: r2, facts: res.facts })), ['Big Hitter ex', 'Helper 1 ex (support)'])
})

test("a card's own full name beats another card's shortened alias: Zoroark / N's Zoroark ex", () => {
  const titles = assignTitles(['Zoroark', "N's Zoroark ex"], "Zoroark / N's Zoroark ex")
  assert.deepEqual(titles.get('Zoroark'), { start: 0, len: 7 })
  assert.deepEqual(titles.get("N's Zoroark ex"), { start: 10, len: 14 }, 'not the first "Zoroark"')
  const rows = [
    row('Zorua', 4, 'pokemon', 'Basic', 'zorua'),
    row('Zoroark', 2, 'pokemon', 'Stage1', 'zoroark'),
    row("N's Zorua", 3, 'pokemon', 'Basic', 'nzorua'),
    row("N's Zoroark ex", 3, 'pokemon', 'Stage1', 'nzoroark'),
    row('Darkness Energy', 8, 'energy'),
  ]
  const f = new Map<string, ArtCardFacts>([
    ['zoroark', factsWith(['Darkness'], [['Darkness,Colorless', '130']], 'Zorua', [])],
    ['zorua', factsWith(['Darkness'], [['Darkness', '20']], null, [])],
    ['nzoroark', factsWith(['Darkness'], [['Darkness,Colorless,Colorless', '200']], "N's Zorua", [])],
    ['nzorua', factsWith(['Darkness'], [['Darkness', '20']], null, [])],
  ])
  const spec = deriveDeckArt({ deckId: 'z', deckName: "Zoroark / N's Zoroark ex", rows, facts: f })
  assert.deepEqual(spec.featured.map((c) => c.name), ['Zoroark', "N's Zoroark ex"])
  // The plain name inside another card's full name is not a claim on it...
  assert.equal(assignTitles(['Zoroark', "N's Zoroark ex"], "N's Zoroark ex").get('Zoroark'), null)
  // ...and an alias still counts where no card is named in full.
  assert.deepEqual(assignTitles(['Hisuian Zoroark', "N's Zoroark ex"], 'Zoroark box').get('Hisuian Zoroark'), { start: 0, len: 7 })
})

// ── featured Pokémon: the support slot (owner, 2026-12-06) ───────────────────

/** Oricorio ex (me02-018) and Mega Charizard X ex (me02-013), as the catalog prints them. */
const EXCITED_TURBO = ability(
  'As often as you like during your turn, if you have any {R} Mega Evolution Pokémon ex in play, you may use this Ability. Attach a Basic {R} Energy card from your hand to 1 of your Benched {R} Pokémon.',
)
function megaCharizardX(coStar: boolean) {
  const rows = [
    row('Charmander', 4, 'pokemon', 'Basic', 'charmander'),
    row('Charmeleon', 2, 'pokemon', 'Stage1', 'charmeleon'),
    row('Mega Charizard X ex', 3, 'pokemon', 'Stage2', 'mcx'),
    row('Oricorio ex', 2, 'pokemon', 'Basic', 'oricorio'),
    row('Fezandipiti ex', 1, 'pokemon', 'Basic', 'fez'),
    row('Fire Energy', 12, 'energy'),
  ]
  const f = new Map<string, ArtCardFacts>([
    ['charmander', factsWith(['Fire'], [['Fire', '20']], null, [ability('If this Pokémon has no Energy attached, it has no Retreat Cost.')])],
    ['charmeleon', factsWith(['Fire'], [['Fire,Fire', '50']], 'Charmander', [])],
    ['mcx', factsWith(['Fire'], [['Fire,Fire', '90×', 'Discard any amount of {R} Energy from among your Pokémon, and this attack does 90 damage for each card discarded in this way.']], 'Charmeleon', [])],
    ['oricorio', factsWith(['Fire'], [['Fire,Fire,Colorless', '110']], null, [EXCITED_TURBO])],
    ['fez', hideNSneak().facts.get('fez')!],
  ])
  if (coStar) {
    rows.push(row('Ceruledge ex', 2, 'pokemon', 'Stage1', 'ceruledge'), row('Charcadet', 2, 'pokemon', 'Basic', 'charcadet'))
    f.set('ceruledge', factsWith(['Fire'], [['Fire,Fire,Colorless', '220']], 'Charcadet', []))
    f.set('charcadet', factsWith(['Fire'], [['Fire', '20']], null, []))
  }
  return { rows, facts: f }
}

test('Oricorio ex is an engine: "as often as you like" is an activated Ability, and 110 is an afterthought', () => {
  assert.equal(isEngine(megaCharizardX(false).facts.get('oricorio')!), true)
  const gardevoir = factsWith(['Psychic'], [['Psychic,Psychic,Colorless', '190']], 'Kirlia', [
    ability('As often as you like during your turn, you may attach a Basic {P} Energy card from your discard pile to 1 of your {P} Pokémon.'),
  ])
  assert.equal(isEngine(gardevoir), false, "Gardevoir ex's 190 keeps it an attacker")
})

test('Mega Charizard X / Oricorio: the attacker, then the support the name names', () => {
  const { rows, facts: f } = megaCharizardX(false)
  const spec = deriveDeckArt({ deckId: 'mcx', deckName: 'Mega Charizard X / Oricorio', rows, facts: f })
  assert.deepEqual(featuredOf(spec), ['Mega Charizard X ex', 'Oricorio ex (support)'])
  assert.deepEqual(spec.types, ['Fire'])
  assert.equal(spec.style, 'power')
})

test('a three-card box: main attacker, co-star attacker, support — in that order', () => {
  const { rows, facts: f } = megaCharizardX(true)
  const spec = deriveDeckArt({ deckId: 'mcx3', deckName: 'Mega Charizard X / Oricorio', rows, facts: f })
  assert.deepEqual(featuredOf(spec), ['Mega Charizard X ex', 'Ceruledge ex', 'Oricorio ex (support)'])
  assert.deepEqual(spec.featured.map((c) => c.role), ['attacker', 'attacker', 'support'])
  // Unnamed, Oricorio is still the support: two copies of an engine is an investment.
  assert.deepEqual(featuredOf(deriveDeckArt({ deckId: 'mcx3', rows, facts: f })), ['Mega Charizard X ex', 'Ceruledge ex', 'Oricorio ex (support)'])
})

test('a one-copy engine is a tech, not the support — unless the deck is named after it', () => {
  const { rows, facts: f } = megaCharizardX(true)
  const one = rows.map((r) => (r.name === 'Oricorio ex' ? { ...r, quantity: 1 } : r))
  assert.equal(SUPPORT_MIN_COPIES, 2)
  // Fezandipiti ex is one copy too: no support at all, and the box stays at two.
  const spec = deriveDeckArt({ deckId: 'mcx1', deckName: 'Mega Charizard X ex', rows: one, facts: f })
  assert.deepEqual(featuredOf(spec), ['Mega Charizard X ex', 'Ceruledge ex'])
  // The player naming it is the player saying it matters.
  const named = deriveDeckArt({ deckId: 'mcx1', deckName: 'Mega Charizard X / Oricorio', rows: one, facts: f })
  assert.deepEqual(featuredOf(named), ['Mega Charizard X ex', 'Ceruledge ex', 'Oricorio ex (support)'])
})

test('a support is never another print of a featured attacker', () => {
  const rows = [
    row('Riolu', 4, 'pokemon', 'Basic', 'riolu'),
    row('Mega Lucario ex', 3, 'pokemon', 'Stage1', 'mlucario'),
    row('Dunsparce', 3, 'pokemon', 'Basic', 'dunsparce'),
    row('Dudunsparce', 2, 'pokemon', 'Stage1', 'dudunsparce'),
    row('Dudunsparce ex', 1, 'pokemon', 'Stage1', 'dudunsparce-ex'),
    row('Fighting Energy', 10, 'energy'),
  ]
  const f = new Map<string, ArtCardFacts>([
    ['mlucario', factsWith(['Fighting'], [['Fighting,Fighting', '270']], 'Riolu', [])],
    ['riolu', factsWith(['Fighting'], [['Fighting', '20']], null, [])],
    ['dunsparce', hideNSneak().facts.get('dunsparce')!],
    ['dudunsparce', hideNSneak().facts.get('dudunsparce')!],
    ['dudunsparce-ex', factsWith(['Colorless'], [['Colorless,Colorless,Colorless', '180']], 'Dunsparce', [])],
  ])
  const spec = deriveDeckArt({ deckId: 'ld', deckName: 'Lucario Dudunsparce', rows, facts: f })
  assert.deepEqual(featuredOf(spec), ['Mega Lucario ex', 'Dudunsparce ex'], 'not Dudunsparce beside Dudunsparce ex')
})

test('a candidate that could be the support is looked up before the pick is final', () => {
  const { rows, facts: all } = megaCharizardX(true)
  const res = resolveFacts(rows, all, 'Mega Charizard X / Oricorio')
  assert.equal(res.unresolved.length, 0)
  assert.deepEqual(
    featuredOf(deriveDeckArt({ deckId: 'r', deckName: 'Mega Charizard X / Oricorio', rows, facts: res.facts })),
    ['Mega Charizard X ex', 'Ceruledge ex', 'Oricorio ex (support)'],
  )
  // With only the attackers' facts, an unchecked two-copy Pokémon could still
  // be the support, so the pick is not final until it is looked up.
  const few = new Map([...all].filter(([k]) => ['mcx', 'charmeleon', 'charmander', 'ceruledge', 'charcadet'].includes(k)))
  const need = factsStillNeeded({ rows, deckName: 'Mega Charizard X ex', facts: few }).map((c) => c.name)
  assert.deepEqual(need, ['Oricorio ex'])
})

test('an engine outside the first batch is looked up even when its line has not been counted yet (PR #449 review)', () => {
  // A Stage 1 engine's unknown score leaves out its Basics' copies (evolvesFrom
  // is a fact), so it can look weaker than a known engine until it is fetched.
  const rows = [
    row('Big Hitter ex', 4, 'pokemon', 'Basic', 'hitter'),
    row('Drawer ex', 4, 'pokemon', 'Basic', 'drawer'),
    row('Filler A', 4, 'pokemon', 'Basic', 'fa'),
    row('Filler B', 4, 'pokemon', 'Basic', 'fb'),
    row('Filler C', 4, 'pokemon', 'Basic', 'fc'),
    row('Filler D', 3, 'pokemon', 'Basic', 'fd'),
    row('Bidoof', 6, 'pokemon', 'Basic', 'bidoof'),
    row('Bibarel', 2, 'pokemon', 'Stage1', 'bibarel'),
    row('Fighting Energy', 10, 'energy'),
  ]
  const all = new Map<string, ArtCardFacts>([
    ['hitter', factsWith(['Fighting'], [['Fighting,Colorless', '230']], null, [])],
    ['drawer', factsWith(['Colorless'], [['Colorless', '120']], null, [DRAW])],
    ['fa', factsWith(['Fighting'], [['Fighting', '10']], null, [])],
    ['fb', factsWith(['Fighting'], [['Fighting', '10']], null, [])],
    ['fc', factsWith(['Fighting'], [['Fighting', '10']], null, [])],
    ['fd', factsWith(['Fighting'], [['Fighting', '10']], null, [])],
    ['bidoof', factsWith(['Colorless'], [['Colorless', '10']], null, [])],
    ['bibarel', factsWith(['Colorless'], [['Colorless,Colorless', '140']], 'Bidoof', [DRAW])],
  ])
  // Bibarel is eighth in the pre-score, and unknown it scores below Drawer ex;
  // its six Bidoof only count once its facts say it evolves from Bidoof.
  assert.ok(!rankCandidates(rows, null).slice(0, FACTS_FOR_TOP).some((c) => c.name === 'Bibarel'))
  const res = resolveFacts(rows, all)
  assert.equal(res.unresolved.length, 0)
  assert.ok(res.facts.has('bibarel'), 'the two-copy Stage 1 engine is looked up before the pick is final')
  assert.deepEqual(
    featuredOf(deriveDeckArt({ deckId: 'bb', rows, facts: res.facts })),
    featuredOf(deriveDeckArt({ deckId: 'bb', rows, facts: all })),
    'the resolved pick is the pick with every fact',
  )
  assert.equal(featuredOf(deriveDeckArt({ deckId: 'bb', rows, facts: res.facts })).at(-1), 'Bibarel (support)')
})
