/**
 * THE ENERGY LADDER (2026-12-05 round, WI-7). A bare number counts when the
 * picture agrees; a badge with no number asks the picture; a picture sure of a
 * FAMILY names the family with the printing open. Fixtures are the owner's
 * 2026-12-05 session (REVIEW §3) over the REAL art families (artFamilies.ts),
 * so a rebuild of `art-families.json` that moved a printing would show here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { artSiblings, energyTypeOf, typeMatesOf } from '../artFamilies.js';
import {
  orderOpenChoices,
  resolveCard,
  type CatalogCard,
  type CatalogPort,
  type OcrFields,
  type PriorMatch,
  type RankedCard,
} from '../resolve.js';
import { groupVerdict } from '../fuse.js';

const MODEL = 'deckpal-card-b32-v2'; // simMin 0.65, marginMin 0.03, simFloor 0.45

const RELEASED: Record<string, string> = {
  mee: '2025-11-14',
  sve: '2023-03-31',
  sm1: '2017-02-03',
  bw1: '2011-04-25',
  xy1: '2014-02-05',
  g1: '2016-02-22',
  svp: '2023-01-01',
  sv01: '2023-03-31',
  sv02: '2023-06-09',
  'sv10.5w': '2025-07-18',
  sv06: '2024-05-24',
};
const TYPES = ['grass', 'fire', 'water', 'lightning', 'psychic', 'fighting', 'darkness', 'metal'];
const ENERGY_IDS = [
  ...['mee', 'sve'].flatMap((s) => Array.from({ length: s === 'mee' ? 16 : 24 }, (_, i) => `${s}-${String(i + 1).padStart(3, '0')}`)),
  'sm1-162', 'sm1-163', 'sm1-164', 'sm1-165', 'sm1-166', 'sm1-167', 'sm1-168', 'sm1-169', 'sm1-170', 'sm1-171',
  'bw1-105', 'bw1-109', 'xy1-132', 'xy1-136', 'g1-79',
];
const energyName = (id: string): string => {
  const t = energyTypeOf(id);
  const label = t ? `${t[0]!.toUpperCase()}${t.slice(1)} Energy` : 'Energy';
  const n = Number(id.slice(id.lastIndexOf('-') + 1));
  return id.startsWith('mee-') && n >= 9 ? `Basic ${label}` : label;
};
const card = (cardId: string, name: string): CatalogCard => {
  const setId = cardId.slice(0, cardId.lastIndexOf('-'));
  const number = cardId.slice(cardId.lastIndexOf('-') + 1);
  return {
    cardId,
    name,
    number,
    numberNumeric: /^\d+$/.test(number) ? Number.parseInt(number, 10) : null,
    setId,
    setName: setId,
    seriesId: 'x',
    rarity: null,
    releasedOn: RELEASED[setId] ?? null,
  };
};
const CARDS: CatalogCard[] = [
  ...ENERGY_IDS.map((id) => card(id, energyName(id))),
  card('sv01-171', 'Energy Retrieval'),
  card('sv10.5w-082', 'Energy Retrieval'),
  card('sv01-014', 'Steenee'),
  card('sv02-231', 'Meowscarada ex'),
  card('sv02-271', 'Meowscarada ex'),
  card('svp-078', 'Meowscarada ex'),
  card('svp-101', 'Pikachu'),
  card('sv06-166', 'Reversal Energy'),
];
// Sanity: the real families still put these where the fixtures assume.
assert.deepEqual([...artSiblings('mee-004')].sort(), ['sve-004', 'sve-012']);
assert.deepEqual([...artSiblings('mee-001')].sort(), ['sve-001', 'sve-009']);
assert.equal(energyTypeOf('mee-012'), 'lightning');
assert.equal(energyTypeOf('sm1-168'), 'psychic');

let unindexed = 0;
const port: CatalogPort = {
  async bySetAndNumber(setId, n) {
    return CARDS.filter((c) => c.setId === setId && c.numberNumeric === n);
  },
  async byNumberAndDenominator() {
    return [];
  },
  async byNumber(n) {
    return CARDS.filter((c) => c.numberNumeric === n);
  },
  async byIds(ids) {
    return CARDS.filter((c) => ids.includes(c.cardId));
  },
  async byName(probe) {
    return CARDS.filter((c) => c.name.toLowerCase().startsWith(probe.prefix));
  },
  async bySet(setId) {
    return CARDS.filter((c) => c.setId === setId).slice(0, 31);
  },
  async unindexedNamesakes() {
    return unindexed;
  },
};

const V = (...xs: [string, number][]) => xs.map(([cardId, similarity]) => ({ cardId, similarity }));
const run = (fields: OcrFields, vector: { cardId: string; similarity: number }[] | null, priors: PriorMatch[] = []) =>
  resolveCard(fields, priors, port, {
    phashConfidentMax: 9,
    ...(vector ? { fusion: { vectorMatches: vector, modelId: MODEL } } : {}),
    artSiblings,
    typeMates: typeMatesOf,
    energyTypeOf,
  });
const ids = (o: { matches: { cardId: string }[] }) => o.matches.map((m) => m.cardId);

// ── 7a: the picture as a group ─────────────────────────────────────────────

test('groupVerdict: sure of a picture its twins crowd, never of a group its top-1 is not in', () => {
  const twins = V(['sve-004', 0.82], ['mee-004', 0.818], ['sve-012', 0.815], ['sve-003', 0.6]);
  assert.deepEqual(groupVerdict(twins, ['mee-004', 'sve-004', 'sve-012'], MODEL), { showable: true, decisive: true });
  // A rival outside the group within marginMin: not decisive.
  assert.equal(groupVerdict(V(['sve-004', 0.82], ['sve-003', 0.8]), ['sve-004', 'mee-004'], MODEL).decisive, false);
  // Below simMin: showable only.
  assert.deepEqual(groupVerdict(V(['sve-004', 0.5], ['sve-003', 0.3]), ['sve-004'], MODEL), { showable: true, decisive: false });
  // One match, nothing to be clear of: not decisive.
  assert.equal(groupVerdict(V(['sve-004', 0.9]), ['sve-004', 'mee-004'], MODEL).decisive, false);
  assert.equal(groupVerdict(twins, ['sve-003'], MODEL).decisive, false);
});

// ── 7b: a bare number needs the picture ────────────────────────────────────

test('MEE 004 with the picture of its SVE twin: Lightning Energy, MEE 004, confident', async () => {
  const o = await run({ setCode: 'MEE', number: '004' }, V(['sve-004', 0.81], ['mee-004', 0.807], ['sve-012', 0.8], ['sve-003', 0.55]));
  assert.equal(o.resolvedBy, 'badge+number');
  assert.equal(o.confident, true);
  assert.equal(o.matches[0]!.cardId, 'mee-004');
  assert.equal(o.open, undefined, 'a printed key named the printing; only the finish is left');
});

test('MEE 003 misread off a Lightning picture: asks, the read card first, Lightning next', async () => {
  const o = await run({ setCode: 'MEE', number: '003' }, V(['sve-004', 0.81], ['mee-004', 0.807], ['sve-012', 0.8]));
  assert.equal(o.confident, false);
  assert.equal(o.matches[0]!.cardId, 'mee-003');
  assert.ok(ids(o).includes('mee-004'));
});

test('MEE 004 with no picture evidence: asks, MEE 004 first', async () => {
  const o = await run({ setCode: 'MEE', number: '004' }, []);
  assert.equal(o.confident, false);
  assert.equal(o.matches[0]!.cardId, 'mee-004');
});

test('SVI and a bare 014: rung 1 is not taken (SVI prints a denominator)', async () => {
  const o = await run({ setCode: 'SVI', number: '014' }, V(['sv01-014', 0.8], ['sve-003', 0.5]));
  assert.notEqual(o.resolvedBy, 'badge+number');
});

test('Grass 001 vs 009: the same TYPE does not confirm, the same PICTURE does', async () => {
  // sm1-164 is Grass in Sun & Moon's design: type agreement only.
  const typeOnly = await run({ setCode: 'MEE', number: '001' }, V(['sm1-164', 0.8], ['sve-003', 0.5]));
  assert.equal(typeOnly.confident, false, 'MEE 009 is one digit away and also Grass');
  const samePicture = await run({ setCode: 'MEE', number: '001' }, V(['sve-001', 0.8], ['sve-003', 0.5]));
  assert.equal(samePicture.confident, true);
  assert.equal(samePicture.matches[0]!.cardId, 'mee-001');
});

test('a type-only agreement confirms where no one-digit neighbour shares the type', async () => {
  // MEE 005 (Psychic) and a Sun & Moon Psychic picture: 005's one-digit
  // neighbours in MEE (001-009, 015) are other types.
  const o = await run({ setCode: 'MEE', number: '005' }, V(['sm1-168', 0.8], ['sve-003', 0.5]));
  assert.equal(o.confident, true);
  assert.equal(o.matches[0]!.cardId, 'mee-005');
});

test('SVP 078 and its main-set twin picture: confident; an unrelated picture: asks', async () => {
  const twin = await run({ setCode: 'SVP', number: '078' }, V(['sv02-231', 0.8], ['sv02-271', 0.79], ['svp-101', 0.4]));
  assert.equal(twin.confident, true);
  assert.equal(twin.matches[0]!.cardId, 'svp-078');
  const other = await run({ setCode: 'SVP', number: '078' }, V(['sv01-014', 0.8], ['svp-101', 0.5]));
  assert.equal(other.confident, false);
  assert.equal(other.matches[0]!.cardId, 'svp-078');
});

test('with no image index at all, the hash may vouch for a bare number, never for an energy', async () => {
  const promo = await run({ setCode: 'SVP', number: '101' }, null, [{ cardId: 'svp-101', distance: 4 }]);
  assert.equal(promo.confident, true);
  const energy = await run({ setCode: 'MEE', number: '004' }, null, [{ cardId: 'mee-004', distance: 2 }]);
  assert.equal(energy.confident, false);
});

// ── 7c: a badge with no number asks the picture ────────────────────────────

test('MEE, no number, a picture sure of the Lightning twins: MEE 004 by badge + picture', async () => {
  const o = await run({ setCode: 'MEE' }, V(['sve-004', 0.81], ['mee-004', 0.807], ['sve-012', 0.8], ['sve-003', 0.6]));
  assert.equal(o.resolvedBy, 'badge+picture');
  assert.equal(o.confident, true);
  assert.equal(o.matches[0]!.cardId, 'mee-004');
});

test('MEE, no number, a Sun & Moon Psychic picture: "Psychic Energy", MEE 005 and 013 first', async () => {
  const o = await run({ setCode: 'MEE' }, V(['sm1-168', 0.8], ['sm1-162', 0.79], ['sve-021', 0.78], ['sve-003', 0.5]));
  assert.equal(o.confident, false);
  assert.equal(o.printingOpen, true);
  assert.deepEqual(o.open, { kind: 'energy-type', label: 'Psychic Energy' });
  assert.deepEqual(ids(o).slice(0, 2).sort(), ['mee-005', 'mee-013']);
});

test('MEE, no number, Basic Lightning with MEE 004 inside the margin: not badge + picture, the family with both', async () => {
  const o = await run({ setCode: 'MEE' }, V(['mee-012', 0.8], ['mee-004', 0.79], ['sve-004', 0.785], ['sve-003', 0.5]));
  assert.notEqual(o.resolvedBy, 'badge+picture');
  assert.equal(o.confident, false);
  assert.deepEqual(o.open, { kind: 'energy-type', label: 'Lightning Energy' });
  assert.deepEqual(ids(o).slice(0, 2).sort(), ['mee-004', 'mee-012']);
});

test('MEE, no number, no picture, the hash liking a Reversal Energy (the Grass row): every MEE card', async () => {
  const o = await run({ setCode: 'MEE' }, null, [
    { cardId: 'sv06-166', distance: 12 },
    { cardId: 'mee-004', distance: 13 },
  ]);
  assert.equal(o.resolvedBy, 'badge-set');
  assert.equal(o.confident, false);
  assert.equal(o.matches.length, 16);
  assert.ok(ids(o).includes('mee-001'));
  assert.ok(o.matches.every((m) => m.setId === 'mee'));
});

test('a badge the picture decisively contradicts is left as it was (a misread code)', async () => {
  // The vector is sure of an SVI card; the badge read MEE. Rung 2 does not
  // build a list that hides that picture.
  const o = await run({ setCode: 'MEE' }, V(['sv01-014', 0.85], ['sve-003', 0.5]));
  assert.equal(o.confident, true);
  assert.equal(o.matches[0]!.cardId, 'sv01-014');
});

// ── 7d / 7e: a sure picture names the family ───────────────────────────────

test('nothing read, every match a Fire Energy of some era: "Fire Energy", the picture first', async () => {
  const o = await run({}, V(['sve-002', 0.8], ['mee-002', 0.798], ['sve-010', 0.79], ['sm1-165', 0.75], ['sve-018', 0.74]));
  assert.equal(o.confident, false);
  assert.equal(o.printingOpen, true);
  assert.deepEqual(o.open, { kind: 'energy-type', label: 'Fire Energy' });
  assert.equal(o.matches[0]!.cardId, 'sve-002');
  assert.ok(ids(o).includes('mee-010'), 'every printing of the type is offered');
});

test('a picture unsure between two TYPES names no family', async () => {
  const o = await run({}, V(['sve-002', 0.8], ['sve-003', 0.79]));
  assert.equal(o.open, undefined);
  assert.equal(o.confident, false);
});

test('Energy Retrieval with its strip unread: "Energy Retrieval", both printings', async () => {
  const o = await run({ name: 'Energy Retrieval' }, V(['sv10.5w-082', 0.8], ['sv01-171', 0.799], ['sve-003', 0.5]));
  assert.deepEqual(o.open, { kind: 'same-art', label: 'Energy Retrieval' });
  assert.deepEqual(ids(o).sort(), ['sv01-171', 'sv10.5w-082']);
});

test('the printing guard reopening a confident picture says which family', async () => {
  // Decisive for one printing of a same-picture pair (wide margin to a rival).
  const o = await run({}, V(['sv10.5w-082', 0.9], ['sve-003', 0.5]));
  assert.equal(o.printingOpen, true);
  assert.deepEqual(o.open, { kind: 'same-art', label: 'Energy Retrieval' });
});

test('an unindexed namesake holds the family back', async () => {
  unindexed = 1;
  try {
    const o = await run({}, V(['sve-002', 0.8], ['mee-002', 0.798], ['sve-010', 0.79]));
    assert.equal(o.open, undefined);
  } finally {
    unindexed = 0;
  }
});

test('orderOpenChoices: read set, then picture, then type mates; unscored newest first', () => {
  const r = (id: string, similarity: number | null): RankedCard => ({ ...CARDS.find((c) => c.cardId === id)!, distance: null, similarity });
  const out = orderOpenChoices(
    [r('sm1-167', null), r('bw1-105', null), r('sve-004', 0.8), r('mee-012', null), r('mee-004', 0.79), r('sve-020', null)],
    'mee',
    new Set(['mee-004', 'sve-004', 'sve-012']),
    new Set(['mee-004', 'sve-004', 'sve-012', 'mee-012', 'sm1-167', 'sve-020']),
  );
  assert.deepEqual(
    out.map((c) => c.cardId),
    ['mee-004', 'mee-012', 'sve-004', 'sve-020', 'sm1-167', 'bw1-105'],
  );
});

test('flag off: no fusion input, no family is ever named', async () => {
  const o = await run({ name: 'Energy Retrieval' }, null);
  assert.equal(o.open, undefined);
});
