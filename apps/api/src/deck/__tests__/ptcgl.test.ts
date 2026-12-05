import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePtcgl, serializePtcgl, toSerializable, parseMassEntry, serializeMassEntry } from '../ptcgl.js';
import { EXAMPLE_A, EXAMPLE_B, EXAMPLE_C } from './fixtures.js';

const norm = (l: ReturnType<typeof parsePtcgl>['lines'][number]) =>
  ({ quantity: l.quantity, name: l.name, setCode: l.setCode, number: l.number, print: l.print, section: l.section });

for (const [label, text, expectLines] of [
  ['Example A (Charizard ex, PH + SVALT)', EXAMPLE_A, 29],
  ['Example B (ALT + CRZ-GG sub-set)', EXAMPLE_B, 23],
  ['Example C (promo prefixes, no trailer)', EXAMPLE_C, 44],
] as const) {
  test(`round-trip stable: ${label}`, () => {
    const first = parsePtcgl(text);
    assert.equal(first.lines.length, expectLines, 'card-line count');
    const serialized = serializePtcgl(toSerializable(first));
    const second = parsePtcgl(serialized);
    assert.deepEqual(second.lines.map(norm), first.lines.map(norm), 'lines stable across parse->serialize->parse');
  });
}

test('right-to-left parse handles names with colons/hyphens/apostrophes/braces', () => {
  const { lines } = parsePtcgl([
    'Pokémon: 2',
    '1 Xurkitree-GX PR-SM 68',       // hyphen in name, hyphen in set code
    '1 Origin Forme Palkia VSTAR ASR 40',
    '',
    'Trainer: 3',
    "1 Boss's Orders PAL 172",       // apostrophe
    '1 Technical Machine: Devolution PAR 177', // colon in name (§1.5 case 8)
    '2 Air Balloon',                 // bare Trainer line (§1.5 case 4)
    '',
    'Energy: 1',
    '4 Basic {R} Energy SVE 10',     // braces
  ].join('\n'));
  assert.equal(lines[0]!.name, 'Xurkitree-GX');
  assert.equal(lines[0]!.setCode, 'PR-SM');
  assert.equal(lines[3]!.name, 'Technical Machine: Devolution');
  assert.equal(lines[3]!.number, '177');
  assert.equal(lines[4]!.name, 'Air Balloon');   // not mis-split
  assert.equal(lines[4]!.setCode, null);
  assert.equal(lines[5]!.name, 'Basic {R} Energy');
});

test('header counts are advisory; PH preserved; trailer mismatch warns not fails', () => {
  const { lines, warnings, trailerCount } = parsePtcgl([
    'Pokémon: 99',            // wrong on purpose (§1.3)
    '1 Mimikyu PAL 97 PH',
    'Total Cards: 5',         // wrong on purpose
  ].join('\n'));
  assert.equal(lines[0]!.print, 'PH');
  assert.equal(trailerCount, 5);
  assert.ok(warnings.some((w) => w.code === 'TOTAL_MISMATCH'));
});

test('Mass Entry is a different grammar: 1 Goldeen [ME05] 13', () => {
  const { lines } = parseMassEntry('1 Goldeen [ME05] 13\n4 Rare Candy [SVI]\n2 Professor’s Research');
  assert.deepEqual(lines[0], { quantity: 1, name: 'Goldeen', setCode: 'ME05', number: '13', raw: '1 Goldeen [ME05] 13' });
  assert.equal(lines[1]!.setCode, 'SVI');
  assert.equal(lines[1]!.number, null);
  assert.equal(lines[2]!.setCode, null);
  // round-trip
  assert.equal(serializeMassEntry(lines).trim().split('\n')[0], '1 Goldeen [ME05] 13');
});

test('legacy and handwritten quantities, glued sets, and subset numbers parse without losing raw text', () => {
  const parsed = parsePtcgl([
    '******', '##Pokémon - 3', '* 4 Pikachu SSH 65', '- 4 Iono pal 185',
    'Iono x4', 'x4 Iono', '4 x Iono', '• 4 Iono',
    '1 Pikachu VMAX CRZ GG30', '1 Pikachu VMAX BRS TG05', '1 Iono PAL185',
    '1 Iono (PAL 185)', 'Total Cards - 24',
  ].join('\n'));
  assert.equal(parsed.warnings.filter(w => w.code === 'UNRESOLVED_CARD').length, 0);
  assert.equal(parsed.lines[0]!.raw, '* 4 Pikachu SSH 65');
  assert.equal(parsed.lines[1]!.setCode, 'PAL');
  assert.equal(parsed.lines[2]!.quantity, 4);
  assert.equal(parsed.lines[6]!.setCode, 'CRZ-GG');
  assert.equal(parsed.lines[7]!.setCode, 'BRS-TG');
  assert.equal(parsed.lines[8]!.number, '185');
  assert.equal(parsed.lines[9]!.setCode, 'PAL');
});

test('a glued set code preserves every word of a multiword card name', () => {
  const lines = parsePtcgl('1 Charizard ex OBF125\n1 Mew ex pal232\n1 Pikachu VMAX CRZ GG30').lines;
  assert.deepEqual(lines.map(({ name, setCode, number }) => [name, setCode, number]), [
    ['Charizard ex', 'OBF', '125'],
    ['Mew ex', 'PAL', '232'],
    ['Pikachu VMAX', 'CRZ-GG', 'GG30'],
  ]);
});

test('parenthesized card names stay intact while numbered set suffixes unwrap', () => {
  const { lines, warnings } = parsePtcgl([
    '1 Gardevoir (Delta Species)',
    '2 Charizard (Crystal Guardians)',
    '1 Pikachu (Special Delivery)',
    '1 Gardevoir (Delta Species) EX 93',
    '1 Iono (PAL 185)',
    '1 Pikachu VMAX (CRZ GG30)',
  ].join('\n'));
  assert.equal(warnings.length, 0);
  assert.deepEqual(lines.map(({ name, setCode, number }) => [name, setCode, number]), [
    ['Gardevoir (Delta Species)', null, null],
    ['Charizard (Crystal Guardians)', null, null],
    ['Pikachu (Special Delivery)', null, null],
    ['Gardevoir (Delta Species)', 'EX', '93'],
    ['Iono', 'PAL', '185'],
    ['Pikachu VMAX', 'CRZ-GG', 'GG30'],
  ]);
});

test('a zero or absurd quantity is an unparseable line, not a card line with quantity 0', () => {
  // deck_card.quantity is CHECK (1..60): a "0 Pikachu" line that parsed as a
  // card passed the import dry run and then failed the real write with a 500.
  const parsed = parsePtcgl('Pokémon: 2\n0 Pikachu SVI 63\n4 Pikachu ex SVI 63\n99999999999999999999 Pikachu SVI 63\n');
  assert.deepEqual(parsed.lines.map((l) => [l.quantity, l.name]), [[4, 'Pikachu ex']]);
  const bad = parsed.warnings.filter((w) => w.code === 'UNRESOLVED_CARD');
  assert.deepEqual(bad.map((w) => w.line), ['0 Pikachu SVI 63', '99999999999999999999 Pikachu SVI 63']);

  const mass = parseMassEntry('0 Goldeen [ME05] 13\n2 Goldeen [ME05] 13\n');
  assert.deepEqual(mass.lines.map((l) => l.quantity), [2]);
  assert.equal(mass.warnings.length, 1);
  assert.equal(mass.warnings[0]!.line, '0 Goldeen [ME05] 13');
});
