/**
 * The OCR resolution ladder — CROSSWALK.md §7.3, made executable.
 *
 * Given what OCR could read off a card's bottom strip and title, plus whatever
 * the phash matcher already thought, decide WHICH CARD this is. Pure: the
 * catalogue arrives through `CatalogPort`, so the whole ladder is testable
 * against a fixture without Postgres. The Postgres implementation is in
 * `catalogPort.ts`; the HTTP shell is in `router.ts`.
 *
 * ── WHY A LADDER AND NOT A SCORE ────────────────────────────────────────────
 *
 * Because the rungs are not commensurable. `(printed code, number)` is unique
 * across 20,444 of 21,068 physical cards with ZERO collisions; `number +
 * denominator` resolves 63.4% of the time; `name + number + denominator` is
 * 99.6% unique; `name` alone leaves a mean of 4.7 candidates and up to 114
 * (Pikachu). Blending those into one number would let three weak signals
 * outvote the one strong one. A rung-1 hit is a DIFFERENT KIND of evidence
 * from a Hamming distance, and §7.4 is explicit that it deserves its own label
 * rather than a fudged distance.
 *
 * ── IDENTITY ONLY. NEVER THE PRINTING ──────────────────────────────────────
 *
 * This endpoint answers "which card", and stops. Which VARIANT — reverse holo,
 * first edition, jumbo — is a separate unresolved dimension and the house
 * ruling is that the two are never blended: a confident identity must not be
 * allowed to launder a guess about the printing, and an unknown printing must
 * not drag down a certain identity. There is deliberately no variant field in
 * anything this module returns.
 *
 * ── TWO RUNGS ANSWER A WEAKER QUESTION ON PURPOSE ──────────────────────────
 *
 * Rung 9 reads the text in the MIDDLE of the card — attacks, ability, rules
 * text, flavour line — and it is an escalation the device only reaches for when
 * the name and the number have both failed. What that text identifies is the
 * card FAMILY, because every printing of one card carries the same words; it
 * cannot identify a printing at any confidence. So rung 9 is confident only
 * when the family it lands on has exactly one printing, and otherwise returns
 * `matched: false` carrying the family's printings as candidates. `familyText.ts`
 * holds the reasoning and the measurements.
 *
 * RUNG 5b IS THE SAME RULE KEYED ON THE NAME, and it is the 2026-09-07 owner
 * report made structural. A card in a toploader shows its title and hides its
 * bottom strip, so OCR reads a NAME and no number — and until this rung existed
 * the name could only FILTER the phash priors (rung 7). When phash's top-25 held
 * no card of that name, which is the ordinary case for a hash that has already
 * failed, the name evidence was DISCARDED and the reader was shown the hash's
 * near-random list under a chip that said `read "Ultra Ball"`. The owner's words:
 * "as silly as it gets."
 *
 * The catalogue knows every card called Ultra Ball. A name that resolves to a
 * catalogue name family therefore returns that family's printings as SHOWABLE
 * candidates — `matched: false`, best first — exactly as rung 9 does with the
 * text family, because it is exactly the same fact: a family is not a card. It
 * is confident only when the family has ONE printing and the read was exact.
 *
 * Both rungs compose with the vector the same way, through `corroborate`: a
 * family the print narrowed to a handful, plus a vector top-1 inside it, is two
 * signals covering each other's blind spot and becomes 'corroborated'.
 *
 * ── AND ONE RUNG DOES NOT READ THE CARD AT ALL ─────────────────────────────
 *
 * The image vector. Owner ruling, 2026-09-06: "Ensure that the image vector
 * match is still a point of data in the match" — it is an independent signal
 * inside THIS resolver, not a second endpoint with a competing opinion. Three
 * rules, all in `fuse.ts`, all consulted from here:
 *
 *   1. A key that resolved is never reviewed by the vector alone. OCR wins a
 *      disagreement, because a printed set code and a cosine are not the same
 *      kind of claim. (Since 2026-10-10 a key resolved on the NUMBER is
 *      reviewed when the printed NAME agrees with a different card that the
 *      vector, or the name together with the denominator, also names. That is
 *      printed evidence against printed evidence, and a misread digit can land
 *      on a real card. See `letTheNameQuestionTheKey`.)
 *   2. Corroboration: where a key narrowed the world to a handful it cannot
 *      choose between — `014/198` is Steenee or Floragato — and the vector's
 *      own top-1 is one of them, the agreement is the answer. `resolvedBy`
 *      becomes 'corroborated'.
 *   3. Alone, the vector needs the calibrated gate, and it is the LAST rung
 *      that can name a card.
 *
 * The perceptual hash is demoted by the same ruling: inside the near-exact band
 * it may confirm somebody else's answer and it may no longer produce one.
 *
 * EVERY IMAGE RULE IS SKIPPED unless `opts.fusion` is present, which
 * `router.ts` populates only when `SCAN_EMBED_MATCH=true`. With it absent no
 * vector is consulted anywhere and nothing is corroborated. One post-climb
 * step still runs with the flag off, because it reads only print: branch 2 of
 * `letTheNameQuestionTheKey`, where the printed name and the denominator name
 * another card and a confident number becomes a question.
 *
 * ── WHAT THE PRE-2023 77% GETS ─────────────────────────────────────────────
 *
 * English cards only began printing a text set code with Scarlet & Violet
 * (2023-03-31). For the other 16,264 physical cards there is no badge to read
 * and rung 1 is unreachable — not a bug to patch but the structural fact the
 * ladder is shaped around. Those cards are carried by `name + number +
 * denominator`, which needs no set code at all and is 99.6% unique.
 */
import { THRESHOLDS } from '@deckpal/matching';
import { resolveBadge, type BadgeResolution } from './printedSetCode.js';
import {
  MIN_SHARED_TOKENS,
  chooseFamily,
  planProbe,
  readTokens,
  type FamilyTextCard,
} from './familyText.js';
import {
  PHASH_NEAR_EXACT,
  corroborate,
  corroborateByPicture,
  groupVerdict,
  vectorVerdict,
  type Corroborators,
  type VectorMatch,
  type VectorVerdict,
} from './fuse.js';

// ── The catalogue, as this module needs to see it ───────────────────────────

export interface CatalogCard {
  /** TCGdex id: 'sv01-014'. The `cardId` every other scan response uses. */
  cardId: string;
  name: string;
  /** `card.local_id`, opaque and printed-as-is: '006', '13', 'TG03', 'Museum'. */
  number: string;
  /**
   * `card.local_id_numeric` — NULL when local_id is not purely numeric. Joins
   * happen on this and never on the text, because TCGdex zero-padding is
   * per-set inconsistent (`sv09-001` but `swsh9-100`) and a text join would
   * miss half the catalogue (CROSSWALK §7.2 step 2).
   */
  numberNumeric: number | null;
  setId: string;
  setName: string;
  /** Series tcgdex id — the caller needs it to build image URLs; this module never touches images. */
  seriesId: string;
  rarity: string | null;
  /**
   * The set's release date (ISO), when the port knows it. Only orders the
   * printings of an open family (`orderOpenChoices`: newest set first among
   * cards nothing else ranks). Never on the wire.
   */
  releasedOn?: string | null;
}

export interface CatalogPort {
  /** rung 1: `set_id = X AND local_id_numeric = N`. */
  bySetAndNumber(setId: string, numeric: number): Promise<CatalogCard[]>;
  /** rung 3: `local_id_numeric = N AND card_set.card_count_official = D`. */
  byNumberAndDenominator(numeric: number, denominator: number): Promise<CatalogCard[]>;
  /** rung 5/6: `local_id_numeric = N`. Mean 66 rows, max 183. */
  byNumber(numeric: number): Promise<CatalogCard[]>;
  /** Hydration for `priorMatches`, which arrive as bare ids. */
  byIds(cardIds: readonly string[]): Promise<CatalogCard[]>;

  /**
   * rung 5b: every catalogue card whose name could be the one that was read.
   *
   * A SUPERSET, deliberately. The port answers with what an index can cheaply
   * find — a prefix of the folded name, plus a trigram neighbourhood for the
   * misread — and `narrowByName` then applies §5's tiers to what comes back, so
   * the decision about what counts as the same name lives in ONE place (here,
   * pure, tested without a database) rather than being half-expressed in SQL.
   *
   * OPTIONAL for the same reason `byTextTokens` is: a port that cannot answer
   * simply does not implement it, this rung never runs, and every other rung
   * behaves exactly as it did before the rung existed.
   */
  byName?(probe: NameProbe): Promise<CatalogCard[]>;

  /**
   * rung 9, coarse prefilter: cards whose `card_text.tokens` share at least
   * `minOverlap` of `probeTokens`, with a family key and a bag to score.
   *
   * OPTIONAL, and that is the graceful-skip mechanism rather than an oversight.
   * The table it reads (migration 049) does not exist on a deployment that has
   * not migrated, and is empty on one that has not re-synced. A port that
   * cannot answer this simply does not implement it, the ladder never asks, and
   * every other rung behaves exactly as it did before rung 9 existed.
   */
  byTextTokens?(probeTokens: readonly string[], minOverlap: number): Promise<FamilyTextCard[]>;
  /**
   * rung 9, second half: EVERY printing of one family.
   *
   * A separate query on purpose. How many printings a family has is the entire
   * basis of the confident/not-confident split, and the prefilter's pool is
   * capped — answering "exactly one printing" from a truncated list is how a
   * family with six prints gets reported as a certainty. This one is an
   * equality on `card.playable_fingerprint`, which migration 047 indexed for
   * precisely this read.
   */
  byFamilyKey?(familyKey: string): Promise<FamilyTextCard[]>;
  /**
   * `card_set.card_count_official` for each set id — the printed denominator.
   * The `name+denominator` rung's one extra read. OPTIONAL like the two above:
   * a port without it never reaches that rung, and every other rung is
   * unchanged.
   */
  officialCounts?(setIds: readonly string[]): Promise<Map<string, number | null>>;
  /**
   * How many cards that share `card`'s exact name sit in a set the image index
   * has NOT SEEN: a set with no vector at the current stamp. Those cards cannot
   * be anyone's nearest picture, so a vector that picked one of their namesakes
   * may only have picked the closest card the index happens to hold
   * (`holdForTheUnindexed`). A card with no art in an otherwise indexed set does
   * not count: nobody can index it, and it must not block its name for ever.
   *
   * OPTIONAL like the rest: a port without it skips the guard.
   */
  unindexedNamesakes?(card: CatalogCard): Promise<number>;
  /**
   * Every card of one set, catalogue order (2026-12-05, WI-7c). Rung 2 offers
   * a SMALL set whole (`SMALL_SET_MAX`) when a badge was read with no number,
   * so the right energy is in the picker even with no picture at all. OPTIONAL
   * like the rest: a port without it never offers the whole set.
   */
  bySet?(setId: string): Promise<CatalogCard[]>;
}

// ── Request / response ──────────────────────────────────────────────────────

export interface OcrFields {
  name?: string;
  /** The numerator, as read. Zero padding is preserved and ignored. */
  number?: string;
  /**
   * The denominator, as read. ABSENT IS MEANINGFUL: the energy and promo sets
   * print none at all, so a missing denominator is a signal rather than a
   * failed read (CROSSWALK §7.1).
   */
  denominator?: string;
  /** The badge, as read, language subscript and all: 'SVIEN' is the expected shape. */
  setCode?: string;
  /**
   * Whole-card OCR text — attacks, ability, rules text, the flavour line — as
   * up to 24 lines in reading order.
   *
   * ESCALATION ONLY. The device sends this when the name AND the number both
   * failed to extract, and at no other time. It is not a cheap extra signal to
   * bolt onto a good read: the whole middle of the card is a large, slow OCR
   * region, and everything it can say is said better by the two small ones.
   *
   * Sending it anyway is not an error and cannot corrupt an answer — rung 9
   * runs last and every rung that resolves from a name, a number or a badge
   * returns before it — but it will cost the request an OCR pass and a query
   * for nothing.
   */
  bodyLines?: string[];
}

export interface PriorMatch {
  cardId: string;
  /** phash Hamming distance, 0 (identical) to 64 (opposite). */
  distance: number;
}

export type ResolvedBy =
  | 'badge+number'
  | 'number+denominator'
  | 'name+number'
  /**
   * The NAME plus the DENOMINATOR, with the numerator thrown away — the rung for
   * a dropped digit. OCR reads `063/182` as `03/182` often enough to matter
   * (scan benchmark, 2026-10-09: 9 of 256 real crops), and `3/182` then names a
   * real but WRONG pair of cards. The denominator is a different glyph run from
   * the numerator and the name is a different region of the card, so "the only
   * Barraskewda in a 182-card set" survives a numerator misread intact.
   */
  | 'name+denominator'
  /**
   * Rung 5b — the read name resolved to a catalogue NAME FAMILY, and what came
   * back is that family's printings.
   *
   * A LABEL OF ITS OWN AND EMPHATICALLY NOT 'prior-only', which is what this
   * case used to report. The two say opposite things: 'prior-only' means "OCR
   * added no key, here is the hash's list", and a caller that reads it knows the
   * candidates are ranked by Hamming distance. These candidates are not — they
   * are every card of that name, most carry `distance: null` because the hash
   * never nominated them, and a client that merged them into a distance ranking
   * on the strength of a `prior-only` would be ranking by a field half of them
   * do not have.
   */
  | 'name-family'
  | 'family-text'
  /**
   * The image vector answered ALONE, on a decisive margin in vector space, with
   * nothing else to agree with it. `fuse.ts` owns what "decisive" means.
   */
  | 'vector'
  /**
   * TWO INDEPENDENT SIGNALS NAMED THE SAME CARD, neither of them sufficient by
   * itself. The 2026-09-06 ruling's shape: the vector is a data point in the
   * one match rather than a competing answer, so the case where it BREAKS A TIE
   * the OCR ladder could not — `014/198` is Steenee or Floragato and the
   * printed key genuinely cannot say which — gets its own label instead of
   * being laundered into whichever rung happened to produce the tie.
   *
   * A caller reading `confident` needs nothing more than the other rungs give
   * it. A caller ASKING WHY, which is every debugging session and the whole
   * accuracy benchmark, needs to know the answer came from an agreement.
   */
  | 'corroborated'
  /**
   * 2026-12-05 (WI-7c). A set badge with no number, and a picture that leaves
   * exactly ONE card of that set: the badge ruled the other sets' printings of
   * the picture out, exactly as a denominator does for `corroborateByPicture`.
   * A printed key (`PRINTED_KEYS`).
   */
  | 'badge+picture'
  /**
   * 2026-12-05 (WI-7c). A set badge with no number: the vector's and the
   * hash's cards in that set (and, for a set of `SMALL_SET_MAX` cards or
   * fewer, every card of it). Corroboratable like any keyed list. Shown by the
   * client as the read's own list, which `prior-only` never is.
   */
  | 'badge-set'
  | 'prior-only';

/**
 * IDENTIFIED, PRINTING OPEN (2026-12-05, WI-7d). The picture (with the name or
 * the badge where they were read) is sure of the card's FAMILY: a basic
 * energy's type, or a set of printings that share one picture. Which printing
 * is the reader's to say. `label` is what the row is titled:
 * "Lightning Energy", "Energy Retrieval".
 */
export interface OpenFamily {
  kind: 'energy-type' | 'same-art';
  label: string;
}

export interface RankedCard extends CatalogCard {
  /** The phash distance from `priorMatches`, or null when the priors never nominated this card. */
  distance: number | null;
  /**
   * The cosine similarity from `vectorMatches`, or null when the vector never
   * nominated this card — which includes EVERY card when the embedding matcher
   * is switched off, since the ladder is then never given any.
   */
  similarity: number | null;
}

export interface ResolveOutcome {
  /**
   * A CARD was identified. Everywhere except rung 9 this is simply
   * `matches.length > 0`; rung 9 is the one rung that can return candidates
   * while reporting `matched: false`, because body text identifies a family and
   * a family with several printings is not a card. See `familyText.ts`.
   */
  matched: boolean;
  confident: boolean;
  resolvedBy: ResolvedBy;
  matches: RankedCard[];
  /** Not part of the wire response; kept for logging and tests. */
  badge: BadgeResolution;
  /**
   * Not part of the wire response either. Set only on a 'corroborated' answer
   * that `done`/`familyDone` reached over a KEYED list: the rung whose key built
   * the list the vector chose from — and only when that whole list is in
   * `matches`, so a reader of this field can see every card the key allowed.
   * The printing guard (`openThePrinting`) reads it: a printed key that already
   * left every same-art sibling out has decided the printing by itself.
   * Never set by `letDecisiveVectorSpeak`, whose list was not keyed.
   */
  keyedBy?: ResolvedBy;
  /**
   * THE PRINTING GUARD FIRED (`openThePrinting`): a confident answer was handed
   * back unconfident because its card shares its picture with another printing
   * that no printed key ruled out. ABSENT otherwise — never `false` — so a
   * response the guard did not touch is byte-identical to one from before it.
   * `router.ts` puts it on the wire as `printingOpen: true`.
   */
  printingOpen?: true;
  /**
   * THE FAMILY IS NAMED, THE PRINTING IS OPEN (WI-7d). Present only with
   * `printingOpen`, on every answer that is identified at family level,
   * whoever reached it (a sure picture, a badge and a picture, or the printing
   * guard reopening a confident card). ABSENT otherwise. `router.ts` puts it on
   * the wire as `open`.
   */
  open?: OpenFamily;
  /**
   * Not part of the wire response. The card `done` was told the `MAX_MATCHES`
   * cut may not drop (`capKeeping`): the reading a printed number gave, when
   * the name's review turned it into a question. A later step that re-cuts
   * `matches` (the printing guard) must carry it through too.
   */
  pinned?: string;
}

export interface ResolveOptions {
  /**
   * The phash distance below which the priors count as sure of themselves.
   * Supplied by the caller rather than imported so this module stays free of
   * `router.ts` — there is exactly one definition of it, with its measurement,
   * next to the scan endpoint that earned it.
   */
  phashConfidentMax: number;
  /**
   * THE IMAGE EVIDENCE, AND THE FLAG, IN ONE FIELD.
   *
   * Present only when `SCAN_EMBED_MATCH=true`. Absent — the default, and every
   * caller that predates the embedding matcher — and every rule in `fuse.ts` is
   * skipped, no similarity map is built, no `similarity` is reported, and no
   * answer this module gives depends on an image signal. (The print-only steps,
   * including the name's review of a confident number, run either way.)
   *
   * The flag is expressed as the PRESENCE OF EVIDENCE rather than as a boolean
   * beside it on purpose: there is then no state in which the ladder believes
   * fusion is on and has nothing to fuse, and no branch anybody can forget to
   * write. `router.ts` reads the environment; this module never does.
   */
  fusion?: FusionInput;
  /**
   * THE PRINTING GUARD. The other printings that show the same picture as a
   * card (artFamilies.ts), or none. When given, a CONFIDENT answer that no
   * printed key decided — the vector, the hash, a name that every printing
   * shares — on a card that has such siblings is handed back as a question,
   * with the siblings at the top of the list: the picture is right, the
   * printing is the reader's to say. A printed key (badge+number,
   * number+denominator, name+number, name+denominator) names one printing by
   * itself and is left alone — and so is a 'corroborated' answer whose keyed
   * list (`keyedBy`) came from one of those rungs and holds none of the
   * siblings: the key already ruled them out, and the vector only chose among
   * cards with different pictures. Absent, the ladder behaves exactly as before.
   */
  artSiblings?: (cardId: string) => readonly string[];
  /**
   * Reprints that print THIS card's collector number but are catalogued under
   * another (Celebrations Classic Collection: CC002 prints 4/102), so no
   * printed key can separate them. Kept open even after a printed-key rung.
   */
  printedTwins?: (cardId: string) => readonly string[];
  /**
   * For a basic energy, the other printings of its type outside its own
   * same-picture family (artFamilies.ts `typeMatesOf`). They open the printing
   * exactly as `artSiblings` do, but only ADD choices: the reader's list is
   * what it would have been, with these appended in the slots left under
   * `MAX_MATCHES`, so a card's own same-picture printings are never crowded
   * out (Astra, review of #325).
   */
  typeMates?: (cardId: string) => readonly string[];
  /**
   * A BASIC energy's type key ('lightning'), or null (artFamilies.ts
   * `energyTypeOf`). Used by the bare-number check (WI-7b: the hash never
   * vouches for an energy) and to label an open family "Lightning Energy".
   * Absent: no card is treated as a basic energy.
   */
  energyTypeOf?: (cardId: string) => string | null;
}

/** The rungs whose key is PRINTED on one printing only: the set badge or the
 *  number, which differ between two printings of one picture. */
const PRINTED_KEYS: ReadonlySet<ResolvedBy> = new Set<ResolvedBy>([
  'badge+number',
  'badge+picture',
  'number+denominator',
  'name+number',
  'name+denominator',
]);

export interface FusionInput {
  /** The pgvector search's scored candidates, descending by similarity. */
  vectorMatches: readonly VectorMatch[];
  /** Which checkpoint's calibrated thresholds apply. A vector space's gate is
   *  a property of that space, so the id travels with the candidates. */
  modelId: string;
}

/**
 * The most candidates worth returning. Matches `/api/scan`'s own `k` ceiling.
 * Only one path can produce more — rung 5's `byNumber`, mean 66 and max 183 —
 * and a client that has to page through 183 cards has not been helped.
 */
export const MAX_MATCHES = 25;

/** A set this small is offered whole when its badge was read with no number
 *  (rung 2). SVE has 24 cards, MEE 16. */
export const SMALL_SET_MAX = 30;

/** "lightning" -> "Lightning Energy". */
export function energyTypeLabel(type: string): string {
  return `${type.charAt(0).toUpperCase()}${type.slice(1)} Energy`;
}

/**
 * THE ORDER OF AN OPEN FAMILY'S PRINTINGS (WI-7e), one rule for every path
 * that offers them: (1) cards in the read badge's set; (2) the same-picture
 * family; (3) the type mates; (4) anything else. Within a group: by the
 * vector's similarity, then the hash's distance (`rank`'s order), and cards
 * neither signal scored by set release date, newest first. Stable.
 */
export function orderOpenChoices(
  cards: readonly RankedCard[],
  readSetId: string | null,
  picture: ReadonlySet<string>,
  type: ReadonlySet<string>,
): RankedCard[] {
  const group = (c: RankedCard) =>
    readSetId != null && c.setId === readSetId ? 0 : picture.has(c.cardId) ? 1 : type.has(c.cardId) ? 2 : 3;
  return cards
    .map((c, i) => ({ c, i, g: group(c) }))
    .sort((a, b) => {
      if (a.g !== b.g) return a.g - b.g;
      const as = a.c.similarity, bs = b.c.similarity;
      if (as != null && bs != null && as !== bs) return bs - as;
      if (as != null && bs == null) return -1;
      if (as == null && bs != null) return 1;
      const ad = a.c.distance, bd = b.c.distance;
      if (ad != null && bd != null && ad !== bd) return ad - bd;
      if (ad != null && bd == null) return -1;
      if (ad == null && bd != null) return 1;
      const ar = a.c.releasedOn ?? '', br = b.c.releasedOn ?? '';
      if (ar !== br) return ar < br ? 1 : -1;
      return a.i - b.i;
    })
    .map((x) => x.c);
}

// ── Name normalisation (CROSSWALK §5, §7.2 step 4) ──────────────────────────

/**
 * Fold a printed or catalogue card name to the form both sides can be compared
 * in. Mirrors what `card.name_normalized` and the `unaccent()` extension
 * already do in production search (migration 017, `routes/sets.ts`), plus the
 * one divergence between what TCGdex stores and what a card actually prints.
 *
 * What is folded, and why each one is safe:
 *
 *  - **Accents.** 492 cards carry a non-ASCII glyph and the card PRINTS it —
 *    `Poké Ball`, `PokéDex`, `Pokémon Center Lady`. Fold, never strip: dropping
 *    the é would turn `Poké Ball` into `Pok Ball`.
 *  - **Apostrophes.** 1,022 cards; the glyph differs between print (`’`) and
 *    keyboard (`'`). Already folded by `name_normalized`.
 *  - **Parentheticals.** THE one real divergence, and it is 13 cards. TCGdex
 *    disambiguates same-named cards with a suffix no card prints:
 *    `Boss's Orders (Giovanni)`, `Professor's Research (Professor Oak)`,
 *    `PokéDex (HANDY909)`. Six of the seven names also exist in bare form, so
 *    the strip is lossy in both directions — which is why the ORIGINAL name is
 *    what gets returned to the client, and only the comparison is folded.
 *  - **Case.** Folded, with a cost: `ex` (SV era) and `EX` (XY/BW era) are
 *    genuinely different cards and case is the only thing distinguishing them
 *    on the printed line. Folded anyway, because `card.name_normalized` is
 *    already casefolded on the other side of the join and matching against it
 *    on any other basis would just fail. The number, not the case, is what
 *    separates those prints here.
 *
 * What is NOT touched: owner prefixes (`Brock's Sandslash` — 983 cards, printed
 * exactly so, not a divergence) and colons (`Technical Machine: Devolution` —
 * 15 cards; never split on one).
 */
/**
 * A trailing `(…)` with no `)` inside it, and the whitespace around it, gone.
 * Written without a regex: `/\s*\([^)]*\)\s*$/` backtracks quadratically on a
 * long run of spaces (CodeQL js/polynomial-redos), and an OCR read reaches it.
 */
function stripTrailingParenthetical(s: string): string {
  const t = s.trimEnd();
  if (!t.endsWith(')')) return s;
  const open = t.lastIndexOf('(');
  if (open < 0 || t.indexOf(')', open) !== t.length - 1) return s;
  return t.slice(0, open).trimEnd();
}

export function normalizeCardName(raw: string): string {
  return stripTrailingParenthetical(raw.normalize('NFC').replace(/[‘’ʼ′]/g, "'"))
    .normalize('NFD')
    .replace(/\p{Mn}+/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Rule-box suffixes and the delta-species glyph, which OCR reads off a
 * different, harder part of the card than the name itself — a stylised face,
 * often over full-bleed artwork — and routinely drops.
 *
 * The list is CROSSWALK §5's, exactly: `ex`/`EX` (1,410 cards), `GX`/`-GX`
 * (588), `V`/`VMAX`/`VSTAR`/`V-UNION` (932), `LV.X` (30), `BREAK` (35), and the
 * `δ` delta-species marker (192), which §5 says to "treat as optional" because
 * it is printed as a separate glyph after the name.
 *
 * 🔴 The separator is `[\s-]+`, one or more, never zero. With zero,
 * `pokedex` ends in `ex` and would be stripped to `poked`.
 */
const OPTIONAL_SUFFIX = /(?:[\s-]+(?:v-union|vmax|vstar|break|delta|gx|ex|v|δ|lv\.?\s*x))+$/u;

function stripOptionalSuffix(normalized: string): string {
  return normalized.replace(OPTIONAL_SUFFIX, '').trim();
}

/** `latiasex` -> `latias`: an `ex`/`gx` glued onto a stem of 3+ letters, as OCR
 *  reads the stylised suffix with no space. Unchanged when there is none. */
function stripGluedSuffix(normalized: string): string {
  const m = /^(.*[a-z]{3})(?:ex|gx)$/u.exec(normalized);
  return m ? m[1]! : normalized;
}

/**
 * How well a read name matches a catalogue name. Lower is better; null is no
 * match. Tiers, not a score, for the same reason the ladder is a ladder.
 *
 *   0 — identical after normalisation. What §5 measures as "viable and cheap".
 *   1 — identical once an optional rule-box suffix is allowed to be missing
 *       from either side. This is OCR dropping the `ex` off `Iron Valiant ex`.
 *   2 — within a small edit budget. §5 does not specify one; this is a
 *       judgement call, sized so a one- or two-glyph slip on a long name is
 *       forgiven while short names (`Mew`, `Bill`) must be read exactly,
 *       because at three characters an edit budget of 1 reaches half the
 *       Pokédex.
 *
 * Tier 1 can only ever be reached when tier 0 matched nothing, so allowing the
 * suffix to vanish never costs a correct exact hit.
 */
export function nameTier(read: string, candidateName: string): 0 | 1 | 2 | null {
  const r = normalizeCardName(read);
  if (r === '') return null;
  const c = normalizeCardName(candidateName);
  if (r === c) return 0;

  const rs = stripOptionalSuffix(r);
  const cs = stripOptionalSuffix(c);
  if (rs !== '' && cs !== '' && rs === cs) return 1;
  // THE SUFFIX READ GLUED ON: `Latiasex`, `Mewtwogx`. The rule-box suffix is
  // printed in a stylised face right against the name, and OCR regularly reads
  // it with no space (owner session 2026-11-26: "Latiasex" matched no Latias at
  // all, and the capture went to the picker without the card in it). Only on a
  // read that matched nothing exactly above, so a real name ending in those
  // letters is still tier 0 to itself.
  const glued = stripGluedSuffix(rs);
  if (glued !== rs && cs !== '' && glued === cs) return 1;

  const budget = cs.length >= 8 ? 2 : cs.length >= 5 ? 1 : 0;
  if (budget > 0 && levenshtein(rs, cs, budget) <= budget) return 2;
  return null;
}

function levenshtein(a: string, b: string, cap: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const v = Math.min(row[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
      row.push(v);
      if (v < best) best = v;
    }
    if (best > cap) return cap + 1;
    prev = row;
  }
  return Math.min(prev[b.length]!, cap + 1);
}

/**
 * The name OCR read, with the furniture it routinely reads along with it taken
 * off — so the ladder looks up the card's name and not the card's frame.
 *
 * Measured on the scan benchmark (scripts/scan-bench, 2026-10-09), every one of
 * these blocked a correct answer:
 *
 *  - CJK glyphs. The recogniser is the Chinese PP-OCRv4 model; on a stylised
 *    stage badge it emits a stray character (`BAS社 Torchic`). No English card
 *    name contains one.
 *  - The stage / category word in front of the name (`BASIC`, a clipped `BAS`,
 *    `STAGE 1`, `Supporter` misread as `suppoter`). The name ROI starts at the
 *    left edge, where the stage badge sits.
 *  - The HP tail (`Team Rocket's Koffing H70o`, `Wash Rotom HP80C`): the ROI runs
 *    the full width of the title line and the HP sits on it.
 *
 * Returns null when nothing card-like is left (a read that was ONLY `Supporter`
 * names no card, and must not reach the name lookup as if it did).
 */
// Only words NO catalogue name begins with (checked against all 21,291 English
// cards): `Item Finder`, `Pokémon Breeder`, `Tool Box` and `Stadium Nav` are why
// `item`, `pokemon`, `tool` and `stadium` are absent. `basic` is handled apart,
// because 16 cards are named `Basic <Type> Energy` and print it.
const STAGE_WORDS = new Set([
  'bas', 'basc', 'stage', 'stage1', 'stage2', 'stagel', 'stagell', 'supporter', 'suppoter', 'trainer', 'evolves',
]);
export function cleanNameRead(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let s = raw.normalize('NFC').replace(/[⺀-鿿가-힯＀-￯]/g, ' ');
  // The HP tail: `HP80`, `H70o`, `HP 120`, and whatever follows it on the line.
  // No catalogue name contains one.
  // One whitespace character before the `H`, not a run of them: the run made
  // this backtrack quadratically on long blank stretches (CodeQL
  // js/polynomial-redos). Cutting at the match and trimming leaves the same text.
  const hp = /\sH\s?P?\s?\d{2,3}/i.exec(s);
  if (hp) s = s.slice(0, hp.index).trimEnd();
  const tokens = s.split(/\s+/).filter(Boolean);
  const isStage = (t: string, rest: string[]): boolean => {
    const w = t.toLowerCase().replace(/[^a-zé0-9]/g, '');
    if (STAGE_WORDS.has(w)) return true;
    // `BASIC` the stage badge, but not `Basic Water Energy` the card name.
    return w === 'basic' && !/energy$/i.test(rest.join(' '));
  };
  while (tokens.length > 0 && isStage(tokens[0]!, tokens.slice(1))) tokens.shift();
  // `Stage 1` arrives as two tokens; the digit is left alone at the front.
  while (tokens.length > 1 && /^[12l|]$/i.test(tokens[0]!)) tokens.shift();
  // No length floor here: `N` and `AZ` are real cards (bw3-92, xy4-91), and a
  // short read still narrows a printed number at rung 4. `planNameProbe` is
  // what keeps a two-glyph read away from the catalogue-wide name lookup.
  const out = tokens.join(' ').trim();
  if (out && !hasTitleLetters(out)) return null;
  return out || null;
}

/**
 * "BASIC ENERGY" IS NOT A NAME (2026-12-05, F11/F12), the server's copy of the
 * client rule (`apps/web/src/scan/ocr/fields.ts hasTitleLetters`): a read that
 * is only the words basic / energy / special (glued or spaced) and card-type
 * furniture has no title in it, so no client's `Basic Energy ENERGY` is taken
 * as a name. Short real names (`N`, `AZ`) are untouched: the rule only fires
 * when one of those words was present.
 */
const NAMELESS_WORDS = ['basic', 'energy', 'special'];
const NAMELESS_FURNITURE = new Set(['stage', 'trainer', 'item', 'supporter', 'stadium', 'tool', 'tag', 'team']);
export function hasTitleLetters(read: string): boolean {
  const lower = read.toLowerCase();
  if (!NAMELESS_WORDS.some((w) => lower.includes(w))) return true;
  let rest = '';
  for (const tok of lower.split(/\s+/)) {
    let w = tok.replace(/[^a-zà-ÿ]/g, '');
    if (NAMELESS_FURNITURE.has(w)) continue;
    for (const n of NAMELESS_WORDS) w = w.split(n).join('');
    rest += w;
  }
  return rest.length >= 3;
}

/**
 * Could `read` be a damaged reading of `candidateName`?
 *
 * Wider than `nameTier`, on purpose, and used ONLY to ask whether a printed name
 * DISAGREES with the image — never to name a card by itself. OCR's habitual
 * damage to a title is losing a word at one end: the owner prefix
 * (`Quilava` off `Ethan's Quilava`) or the first glyphs (`oice Band` off
 * `Hop's Choice Band`), or keeping junk at the other (`Team Rocket's Koffing H70o`).
 * A read that is a run of the catalogue name, or contains it, agrees.
 */
export function nameAgrees(read: string, candidateName: string): boolean {
  const tier = nameTier(read, candidateName);
  const r = stripOptionalSuffix(normalizeCardName(read));
  const c = stripOptionalSuffix(normalizeCardName(candidateName));
  if (tier != null && tier <= 1) return true;
  // Tier 2's edit budget is for a misread glyph (`Team Rocket'sGiovanni`), not a
  // shorter name: `Kabuto` is two edits from `Kabutops` and a different card.
  // So an edit-distance match agrees only when the lengths nearly match.
  if (tier === 2 && Math.abs(r.length - c.length) <= 1) return true;
  // Only the END of the catalogue name may survive, and only if what was lost
  // is an owner's possessive or the front of a word. A read that is a whole,
  // different card name is a different card: Kadabra is not Abra, Kabuto is not
  // Kabutops, Pikachu is not Flying Pikachu, Potion is not Super Potion.
  if (r.length < 5 || c.length === r.length || !c.endsWith(r)) return false;
  const lost = c.slice(0, c.length - r.length);
  if (/'s $/.test(lost)) return true; // `Quilava` off `Ethan's Quilava`
  return /\p{L}$/u.test(lost); // `oice band` off `Hop's Choice Band`: cut mid-word
}

/**
 * Is `read` a whole-word piece of `candidateName`: what is left of that name
 * when OCR loses a word at either end?
 *
 * The guard on `letTheNameQuestionTheKey`, and deliberately NOT part of
 * `nameAgrees`. Sets print a card and its variant side by side (`M Charizard
 * EX` and `Charizard EX`, `Primal Kyogre EX` and `Kyogre EX`, `Radiant
 * Charizard`, the Alolan and Galarian forms, `Heat Rotom` and `Rotom`, `Energy
 * Switch` and `Switch`, `Hyper Potion` and `Potion`, `Dialga G` and `Dialga`),
 * and the word OCR loses is usually the stylised one: the `M`, the `Primal`,
 * the `G`. So `Charizard EX` read off a card keyed `108/106` (xy2-108, M
 * Charizard EX) is the keyed card's own title with a word missing. It is not
 * evidence against the key, even though it is exactly another card's name.
 * `nameAgrees` must still say no (`Potion` does not SUPPORT `Super Potion` as an
 * answer), but a piece of the keyed card's name cannot argue the key down.
 *
 * Whole words only: `Charizare` is no piece of `Capsakid`, `Mew` no piece of
 * `Mewtwo`. And one direction only. The reverse, a read holding the WHOLE keyed
 * name plus a word (`Rotom` keyed, `Rotom Dex` read), is not a fragment: OCR
 * loses words and keeps junk, it does not add a real word, so a read that is
 * exactly a longer card's name names that card. (A whole-word PREFIX of the
 * keyed name, `Dialga` off `Dialga G`, is a piece and is covered here.)
 */
export function readIsFragmentOf(read: string, candidateName: string): boolean {
  const r = stripOptionalSuffix(normalizeCardName(read));
  const c = normalizeCardName(candidateName);
  return r.length > 0 && r !== c && ` ${c} `.includes(` ${r} `);
}

/** Is `candidateName` exactly `read` with an owner's possessive in front? */
export function ownerPrefixed(read: string, candidateName: string): boolean {
  const r = stripOptionalSuffix(normalizeCardName(read));
  const c = stripOptionalSuffix(normalizeCardName(candidateName));
  return r.length > 0 && c.length > r.length && c.endsWith(r) && /'s $/.test(c.slice(0, c.length - r.length));
}

/**
 * `narrowByName` for the name-family rung, with one widening: a read with NO
 * rule-box suffix keeps the suffixed cards of its name too (tier 1 beside tier
 * 0). OCR drops the stylised `ex`/`V`/`GX` far more often than it invents one:
 * owner session 2026-11-26 read Oricorio ex (me02-018) as "Oricorio", tier 0
 * matched the 17 plain Oricorio and dropped all three Oricorio ex, and the
 * capture went to the picker without its card. A read that DOES carry a suffix
 * is not widened: an `ex` OCR read is evidence. Only here, where nothing is
 * named without the vector's corroboration (`familyDone`); the number rungs
 * keep the strict best tier.
 */
export function narrowByNameFamily(cands: readonly CatalogCard[], read: string): CatalogCard[] {
  const best = narrowByName(cands, read);
  if (!best.length || nameTier(read, best[0]!.name) !== 0) return best;
  const r = normalizeCardName(read);
  if (stripOptionalSuffix(r) !== r) return best;
  const seen = new Set(best.map((c) => c.cardId));
  return [...best, ...cands.filter((c) => !seen.has(c.cardId) && nameTier(read, c.name) === 1)];
}

/** Keep only the candidates matching `read` at the best tier any of them reach. */
export function narrowByName(cands: readonly CatalogCard[], read: string): CatalogCard[] {
  let best: number | null = null;
  const scored: { card: CatalogCard; tier: number }[] = [];
  for (const card of cands) {
    const tier = nameTier(read, card.name);
    if (tier == null) continue;
    scored.push({ card, tier });
    if (best == null || tier < best) best = tier;
  }
  if (best == null) return [];
  return scored.filter((s) => s.tier === best).map((s) => s.card);
}

// ── Rung 5b: the name as a lookup key, and the caps that keep it one ─────────

/**
 * What the catalogue is asked for when the name is all there is.
 *
 * Two strings and not one, because the port needs both halves of what `nameTier`
 * is about to do: `normalized` is the read folded by §5 (what a catalogue name
 * must EQUAL at tier 0, and the centre of the fuzzy neighbourhood at tier 2),
 * and `prefix` is that with the rule-box suffix removed — which every catalogue
 * name reachable at tier 0 or tier 1 must START WITH, in both directions. A read
 * of `Charizard` has to find `Charizard ex`; a read of `Charizard ex` has to
 * find `Charizard`; `charizard%` is the one predicate that does both.
 */
export interface NameProbe {
  /** The read, folded by `normalizeCardName`. */
  normalized: string;
  /** …and with `OPTIONAL_SUFFIX` stripped. Never empty. */
  prefix: string;
}

/**
 * The shortest folded name this rung will look up.
 *
 * A prefix query is only a filter while it is longer than the alphabet's
 * shoulder: `m%` is thousands of cards and would turn a rung into a catalogue
 * dump, and no English card in this catalogue is named in fewer than three
 * letters anyway (`Mew`, `Bea`, `Ivy` are the floor). Below it the rung declines
 * and the ladder falls through exactly as it did before the rung existed — which
 * is also the right answer for the case this actually catches, an OCR read that
 * decayed to one or two glyphs.
 */
export const MIN_NAME_PROBE = 3;

/**
 * How many DISTINCT name families a read may put in front of a reader.
 *
 * Three. The real ambiguities this rung produces are small and known: a printed
 * name TCGdex disambiguates two ways (`Boss's Orders (Giovanni)` and
 * `(Lysandre)` — the card prints neither parenthetical), and a species name that
 * is also the stem of several rule-box cards (`Charizard`, `Charizard ex`,
 * `Charizard VMAX` all match a read of "Charizard" at tier 1). Three covers
 * those with room, and past three a picker has stopped being a choice.
 */
export const MAX_NAME_FAMILIES = 3;

/**
 * …and how many printings of EACH, once there is more than one family.
 *
 * A per-family cap and not just the global `MAX_MATCHES`, because the global one
 * is not a cap on ambiguity: 25 slots filled by the first family's 40 printings
 * would show the reader a screenful of one card and hide the other candidate
 * entirely, which is the failure this rung exists to stop. With ONE family
 * there is nothing to crowd out and every printing is offered, up to
 * `MAX_MATCHES`.
 */
export const MAX_NAME_PRINTINGS = 5;

/** The probe for a read, or null when it is too short to be one. */
export function planNameProbe(read: string): NameProbe | null {
  const normalized = normalizeCardName(read);
  if (normalized.length < MIN_NAME_PROBE) return null;
  // `|| normalized` because a name that is ENTIRELY a rule-box suffix — a read
  // that caught the `ex` and nothing else — strips to the empty string, and an
  // empty prefix is `LIKE '%'`.
  const prefix = stripOptionalSuffix(normalized) || normalized;
  if (prefix.length < MIN_NAME_PROBE) return null;
  return { normalized, prefix };
}

/**
 * Keep the best few families, and the best few printings of each, WITHOUT
 * disturbing the order they were ranked in.
 *
 * The input is already in `rank`'s order — vector agreement first, then phash
 * distance, then catalogue order — and that order is what decides which family
 * is "best": the one owning the highest-ranked card. So this filters rather than
 * regroups, and a family whose printings are scattered through the list stays
 * scattered through it. Re-sorting into family blocks would have quietly
 * promoted whichever family happened to be alphabetically first over the one an
 * independent signal actually pointed at.
 *
 * Families are keyed on the RAW catalogue name and not the folded one, which is
 * the entire point of the guard: `Boss's Orders (Giovanni)` and
 * `Boss's Orders (Lysandre)` fold to one string and are two different cards.
 */
function capNameFamilies<T extends CatalogCard>(ranked: readonly T[]): T[] {
  const kept = new Map<string, number>();
  const out: T[] = [];
  for (const card of ranked) {
    const seen = kept.get(card.name);
    if (seen == null && kept.size >= MAX_NAME_FAMILIES) continue;
    const n = seen ?? 0;
    if (n >= MAX_NAME_PRINTINGS) continue;
    kept.set(card.name, n + 1);
    out.push(card);
  }
  return out;
}

/**
 * The first `MAX_MATCHES` of a ranked list, with `keep` still in it: when the
 * cut would drop that card it takes the last slot instead.
 *
 * For a list that must carry one particular card whatever its rank. The name's
 * review of a confident number (`letTheNameQuestionTheKey`, branch 2) hands the
 * reader the keyed card AND the cards the name names, and the second group can
 * outgrow the cut on its own: Pikachu in 128-card sets is 34 cards, Lightning
 * Energy in 30-card sets 31, Unown in 28-card sets 28. A question that has lost
 * one of its two readings is not the question.
 */
/**
 * AN OPEN ENERGY FAMILY IS LISTED WHOLE (2026-12-05, energy-synth). A basic
 * energy type has up to 50 printings (Fighting) and the reader is asked WHICH
 * of them: a list cut at `MAX_MATCHES` left the truth out of 383 of 1241 named
 * rows. So every member of the family stays, in the order given, and cards
 * outside it only fill up to `MAX_MATCHES`.
 */
function familyList(ranked: readonly RankedCard[], family: ReadonlySet<string>, keep?: string): RankedCard[] {
  const inFamily = ranked.filter((m) => family.has(m.cardId) || m.cardId === keep);
  const others = ranked.filter((m) => !family.has(m.cardId) && m.cardId !== keep);
  const room = Math.max(0, MAX_MATCHES - inFamily.length);
  // Keep the given order: family members and fillers interleave as ranked.
  const fill = new Set(others.slice(0, room).map((m) => m.cardId));
  return ranked.filter((m) => family.has(m.cardId) || m.cardId === keep || fill.has(m.cardId));
}

function capKeeping(ranked: readonly RankedCard[], keep?: string): RankedCard[] {
  const out = ranked.slice(0, MAX_MATCHES);
  if (keep == null || out.some((m) => m.cardId === keep)) return out;
  const pinned = ranked.find((m) => m.cardId === keep);
  if (pinned) out[out.length - 1] = pinned;
  return out;
}

// ── Field parsing ───────────────────────────────────────────────────────────

/**
 * A collector number as an integer, or null.
 *
 * Non-numeric is NOT an error. `mep-Museum` is a real card, `TG03`/`GG05`/`RC12`
 * sub-numbering is real (272 cards), and `card.local_id_numeric` is NULL for all
 * of them by design — so a non-numeric read simply cannot serve as a numeric
 * join key and the ladder falls past every rung that needs one. Rejecting the
 * request instead would turn a card we merely cannot key on into an error the
 * user has to interpret.
 */
export function parseNumber(raw: string | undefined): number | null {
  if (raw == null) return null;
  const s = raw.trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number.parseInt(s, 10);
  return Number.isSafeInteger(n) ? n : null;
}

// ── The ladder ──────────────────────────────────────────────────────────────

interface Priors {
  /** cardId -> best distance, deduped. */
  distance: Map<string, number>;
  /** Hydrated, ordered by ascending distance. */
  cards: RankedCard[];
  /** The single best prior, or null. */
  best: RankedCard | null;
}

/** Everything the ladder hydrated from bare ids in ONE `byIds` round trip. */
interface Evidence {
  priors: Priors;
  /** cardId -> cosine similarity, from `fusion.vectorMatches`. Empty when the
   *  embedding matcher is off, which is what makes `rank` behave as it always
   *  did on that path. */
  similarity: Map<string, number>;
  /** The vector's candidates, hydrated, in the order the search returned them
   *  — which is descending similarity. */
  vectorCards: CatalogCard[];
}

export async function resolveCard(
  fields: OcrFields,
  priorMatches: readonly PriorMatch[],
  port: CatalogPort,
  opts: ResolveOptions,
): Promise<ResolveOutcome> {
  const numeric = parseNumber(fields.number);
  const denominator = parseNumber(fields.denominator);
  const nameRead = cleanNameRead(fields.name);
  const badge = resolveBadge(fields.setCode, denominator);

  const evidence = await hydrateEvidence(priorMatches, opts.fusion?.vectorMatches ?? [], port);
  const priors = evidence.priors;

  // What the image says, before anything else is known. Null when the matcher
  // is off — and `corroborate` and the vector rung both treat null as "this
  // signal does not exist", never as "this signal disagreed".
  const vector: VectorVerdict | null = opts.fusion
    ? vectorVerdict(opts.fusion.vectorMatches, opts.fusion.modelId)
    : null;

  // THE HASH, DEMOTED. Its top-1 is offered as a corroborator only inside the
  // near-exact band, and only when fusion is on at all — outside that band it
  // keeps the single job it has always had, which is `priorsContradict`.
  const signals: Corroborators = {
    vector,
    phashNearExact:
      opts.fusion && priors.best && priors.best.distance != null && priors.best.distance <= PHASH_NEAR_EXACT
        ? priors.best.cardId
        : null,
  };

  /** `keyedBy` for a corroboration over `cards` — only when the whole keyed
   *  list survived the `MAX_MATCHES` cut, so the printing guard can see every
   *  card the key allowed (no printed-key rung comes near 25 in practice). */
  const keyedFrom = (resolvedBy: ResolvedBy, cards: readonly CatalogCard[]): { keyedBy?: ResolvedBy } =>
    cards.length <= MAX_MATCHES ? { keyedBy: resolvedBy } : {};

  /**
   * The vector's agreement with a keyed list: its top-1 as a card
   * (`corroborate`), or, for a list a PRINTED key built, its top-1 as a picture
   * with one printing left in the list (`corroborateByPicture`, fuse.ts). The
   * second needs the art families, so it is silent wherever the printing guard
   * is off.
   */
  const agreement = (resolvedBy: ResolvedBy, ids: readonly string[]): string | null =>
    corroborate(ids, signals) ??
    (opts.fusion && opts.artSiblings && PRINTED_KEYS.has(resolvedBy)
      ? corroborateByPicture(ids, signals, opts.fusion.vectorMatches, opts.artSiblings, opts.fusion.modelId)
      : null);

  // ── The picture as a FAMILY (2026-12-05, WI-7) ──────────────────────────
  // Only with the image evidence AND the art families: a deployment without
  // either never names a family, and every answer below is what it was.
  const vm = opts.fusion?.vectorMatches ?? [];
  const familyOn = opts.fusion != null && opts.artSiblings != null;
  const pictureGroup = (id: string): string[] => [id, ...(opts.artSiblings?.(id) ?? [])];
  const typeGroup = (id: string): string[] => [...pictureGroup(id), ...(opts.typeMates?.(id) ?? [])];
  const energyType = (id: string): string | null => opts.energyTypeOf?.(id) ?? null;
  const setOfId = (id: string): string => id.slice(0, id.lastIndexOf('-'));
  /** Is the vector sure of this group (top-1 in it, clear of every card outside it)? */
  const sureOf = (group: readonly string[]): boolean =>
    opts.fusion != null && group.length > 1 && groupVerdict(vm, group, opts.fusion.modelId).decisive;
  /** A near-exact hash on a card outside the group is a disagreement. */
  const hashAllowsGroup = (group: readonly string[]): boolean =>
    signals.phashNearExact == null || group.includes(signals.phashNearExact);
  const openLabel = (lead: CatalogCard): OpenFamily => {
    const t = energyType(lead.cardId);
    return t ? { kind: 'energy-type', label: energyTypeLabel(t) } : { kind: 'same-art', label: lead.name };
  };

  /**
   * THE FAMILY-LEVEL ANSWER (WI-7d): identified, printing open. Every printing
   * of `leadId`'s type group (its picture group for anything but a basic
   * energy), ordered by `orderOpenChoices`. Null when the group is one card,
   * which is a card and not a family.
   */
  const familyAnswer = async (
    resolvedBy: ResolvedBy,
    leadId: string,
    readSetId: string | null,
  ): Promise<ResolveOutcome | null> => {
    const pic = pictureGroup(leadId);
    const typ = typeGroup(leadId);
    if (typ.length < 2) return null;
    const rows = await port.byIds(typ);
    const lead = rows.find((c) => c.cardId === leadId);
    if (!lead) return null;
    const ordered = orderOpenChoices(
      rank(rows, priors.distance, evidence.similarity),
      readSetId,
      new Set(pic),
      new Set(typ),
    ); // the WHOLE family, uncapped (`familyList`): the reader picks from it
    return { matched: true, confident: false, printingOpen: true, open: openLabel(lead), resolvedBy, matches: ordered, badge };
  };

  /**
   * A BARE NUMBER NEEDS THE PICTURE (WI-7b). `SVE`/`SVP`/`MEE`/`MEP` print a
   * number with no denominator, and a misread digit there is another card of
   * the same set: the number is believed only when the picture agrees.
   */
  const pictureAgrees = (k: CatalogCard): boolean => {
    const t = opts.fusion ? THRESHOLDS[opts.fusion.modelId] : undefined;
    const top = vm[0];
    if (vector?.showable && vector.cardId && top) {
      // 1. The same picture as the vector's top-1.
      if (pictureGroup(vector.cardId).includes(k.cardId)) return true;
      // 2. The same basic energy type, another era's design. Not where a
      //    one-digit misread lands on another card of that type in the set
      //    (Grass 001/009 in SVE and MEE): there only the same picture counts.
      if (energyType(k.cardId) != null && typeGroup(vector.cardId).includes(k.cardId)) {
        const kn = k.number;
        const confusable = typeGroup(k.cardId).some((id) => {
          if (id === k.cardId || setOfId(id) !== k.setId) return false;
          const n = id.slice(id.lastIndexOf('-') + 1);
          if (n.length !== kn.length) return false;
          let diff = 0;
          for (let i = 0; i < n.length; i++) if (n[i] !== kn[i]) diff++;
          return diff === 1;
        });
        if (!confusable) return true;
      }
      // 3. The picture cannot tell it from its own top-1.
      const m = vm.find((x) => x.cardId === k.cardId);
      if (t && m && top.similarity - m.similarity < t.marginMin) return true;
      return false;
    }
    // 4. No image index on this deployment at all: the hash may vouch, but
    //    never for an energy (it cannot tell the types apart).
    if (!opts.fusion && energyType(k.cardId) == null) {
      const d = priors.distance.get(k.cardId);
      return d != null && d <= opts.phashConfidentMax;
    }
    return false;
  };

  /**
   * Finish a rung.
   *
   * `corroboratable` says whether the candidate list was narrowed by a KEY —
   * a badge, a number, a denominator, a name, a family. Only such a list is
   * worth an independent signal's agreement: "the vector's top-1 is one of the
   * two cards this printed number allows" is a coincidence, and "the vector's
   * top-1 is one of the twenty-five cards the hash liked" is not.
   *
   * `keep` is a card id the `MAX_MATCHES` cut may not drop (see `capKeeping`).
   */
  const done = (
    resolvedBy: ResolvedBy,
    cards: readonly CatalogCard[],
    confident: boolean,
    corroboratable = true,
    keep?: string,
  ): ResolveOutcome => {
    const matches = capKeeping(rank(cards, priors.distance, evidence.similarity), keep);
    if (matches.length === 0) return { matched: false, confident: false, resolvedBy, matches, badge };
    const pin = keep != null && matches.some((m) => m.cardId === keep) ? { pinned: keep } : {};
    // RULE 1: a key that resolved is not up for review here. Nothing below can
    // demote it, and the vector is not consulted about it at all. (The one
    // review a confident key gets is after the climb, and it needs the printed
    // NAME to point elsewhere: `letTheNameQuestionTheKey`.)
    if (confident) return { matched: true, confident: true, resolvedBy, matches, badge };
    // RULE 2: corroboration. Two insufficient signals naming one card.
    const winner = corroboratable ? agreement(resolvedBy, matches.map((m) => m.cardId)) : null;
    if (winner) {
      const lead = matches.find((m) => m.cardId === winner)!;
      return {
        matched: true,
        confident: true,
        resolvedBy: 'corroborated',
        // The agreed card first, and the rest kept rather than dropped: the
        // reader who disagrees with a confident answer still needs somewhere to
        // go, and that is the same list they would have been shown a moment ago.
        matches: [lead, ...matches.filter((m) => m.cardId !== winner)],
        badge,
        ...keyedFrom(resolvedBy, cards),
        ...pin,
      };
    }
    return { matched: true, confident: false, resolvedBy, matches, badge, ...pin };
  };

  /**
   * Finish a rung that produced a FAMILY rather than a card — rung 5b's name
   * family and rung 9's text family, which differ in how they were found and in
   * nothing else that matters here.
   *
   * `sole` is the one printing this evidence identifies, or null. Null is the
   * ordinary case and it is not a failure: it is the honest report that the
   * family has several printings, or that the read was too approximate to be
   * sure which family it even was.
   *
   * 🔴 `matched: false` with a non-empty `matches` comes out of here and out of
   * nowhere else in this module. It is the literal truth — no CARD was matched,
   * and here is the short list a human can finish from — and it is what keeps an
   * auto-add path from banking a printing nobody chose.
   */
  const familyDone = (
    resolvedBy: ResolvedBy,
    cards: readonly CatalogCard[],
    sole: CatalogCard | null,
  ): ResolveOutcome => {
    const matches = rank(cards, priors.distance, evidence.similarity).slice(0, MAX_MATCHES);
    // Exactly one printing, and nothing arguing against it. This is the whole of
    // what a family is allowed to be sure about.
    if (sole && matches.length > 0 && !priorsContradict(sole, priors, opts)) {
      return { matched: true, confident: true, resolvedBy, matches, badge };
    }
    // A FAMILY THAT IS NOT A CARD IS THE BEST CORROBORATION CASE THERE IS.
    // The print identifies the WORDS or the NAME, which every reprint shares;
    // the vector identifies the PICTURE, which no two printings share. "It is
    // one of these six Pikachus" plus "the closest image in the whole index is
    // that one" is two signals covering each other's exact blind spot.
    const winner = agreement(resolvedBy, matches.map((m) => m.cardId));
    if (winner) {
      const lead = matches.find((m) => m.cardId === winner)!;
      return {
        matched: true,
        confident: true,
        resolvedBy: 'corroborated',
        matches: [lead, ...matches.filter((m) => m.cardId !== winner)],
        badge,
        ...keyedFrom(resolvedBy, cards),
      };
    }
    return { matched: sole != null && matches.length > 0, confident: false, resolvedBy, matches, badge };
  };

  // The printed number + denominator's candidates when the NAME contradicted
  // all of them (rung 4 below): held back rather than returned, so the name
  // rungs get to try, and handed out at the end only if nothing better turned up.
  let keyedButUnnamed: CatalogCard[] | null = null;
  // `lookupName`'s memo: rung 5b and the post-climb reviews may each ask the
  // catalogue for the read name, and the production query scans `card`.
  let nameLookup: Promise<CatalogCard[]> | null = null;

  const climb = async (): Promise<ResolveOutcome> => {
  // ── Rung 1 — badge + number. 20,444 keys, zero collisions. ────────────────
  // Accepted on its own evidence: §7.4 says a rung-1 hit should skip phash
  // entirely or use it only as a consistency assertion, so the priors get to
  // ORDER this answer and never to veto it. This is the rung that fixes the
  // failure `router.ts` documents — "near-identical same-art reprints at
  // distance 1-6" — and it only fixes it if a losing Hamming distance cannot
  // overrule an exact printed key.
  //
  // Rung 1b lives inside `resolveBadge`: a code whose printed denominator
  // disagrees with the one read is struck out there, so `badge.code` is already
  // null by the time we arrive and the ladder falls to rung 3 on its own.
  // A BARE number (no denominator read) counts here only for a set that
  // prints none, and only when the picture agrees (WI-7b). A pair is
  // untouched.
  if (badge.code && numeric != null && denominator == null && badge.code.denominator === null) {
    const hits = await port.bySetAndNumber(badge.code.setId, numeric);
    if (hits.length === 1) {
      const k = hits[0]!;
      if (pictureAgrees(k)) return done('badge+number', hits, true);
      // The picture disagrees, or there is none: the read card first and
      // pinned, then the picture's candidates. It asks.
      const [kr] = rank([k], priors.distance, evidence.similarity);
      const rest = rank(
        evidence.vectorCards.filter((c) => c.cardId !== k.cardId),
        priors.distance,
        evidence.similarity,
      );
      return { matched: true, confident: false, resolvedBy: 'badge+number', matches: [kr!, ...rest].slice(0, MAX_MATCHES), badge, pinned: k.cardId };
    }
    if (hits.length > 1) return done('badge+number', hits, false);
  } else if (badge.code && numeric != null && denominator != null) {
    const hits = await port.bySetAndNumber(badge.code.setId, numeric);
    if (hits.length > 0) return done('badge+number', hits, hits.length === 1);
    // Zero hits means the NUMBER is wrong, not the badge — the code survived a
    // denominator cross-check to get here. Keep falling; rung 3 re-keys on the
    // denominator, which is the field the number was probably misread beside.
  }

  // ── Rung 2 — badge, no number (svp-500 prints none at all) ────────────────
  // §7.3's action is "restrict the phash query to that set", so the narrowing
  // is applied to the priors rather than fetching up to 226 promo cards nobody
  // can choose between. It reports `prior-only`: the priors are still what
  // answers, they are just answering over a smaller world.
  //
  // 2026-12-05 (WI-7c): the badge asks the PICTURE, not only the hash.
  //   badge + picture   the picture (decisive as a picture) leaves one card of
  //                     the set → that card ('badge+picture', a printed key).
  //   badge + type      a basic energy whose TYPE the picture is sure of → the
  //                     family, printing open, the set's own printings first.
  //   badge + candidates the vector's and the hash's cards in the set
  //                     ('badge-set'); a small set is offered whole.
  if (badge.code && numeric == null) {
    const setId = badge.code.setId;
    if (familyOn && vector?.showable && vector.cardId) {
      const pic = pictureGroup(vector.cardId);
      const inSet = pic.filter((id) => setOfId(id) === setId);
      if (inSet.length === 1 && sureOf(pic) && hashAllowsGroup(pic)) {
        const [k] = await port.byIds(inSet);
        if (k) return done('badge+picture', [k], true);
      }
      if (energyType(vector.cardId) != null) {
        const typ = typeGroup(vector.cardId);
        if (typ.some((id) => setOfId(id) === setId) && sureOf(typ) && hashAllowsGroup(typ)) {
          const fam = await familyAnswer('badge-set', vector.cardId, setId);
          if (fam) return fam;
        }
      }
    }
    // A picture DECISIVE for a card of another set says the badge was misread
    // (a code is three letters off a 26x12 px region): the rung stays exactly
    // what it was, and the image rung below gets its turn. Measured: three
    // real crops a widened rung 2 sent to the reader (bench wi7-a).
    const vectorElsewhere = !!(vector?.decisive && vector.cardId && setOfId(vector.cardId) !== setId);
    const fromVector = opts.fusion && !vectorElsewhere ? evidence.vectorCards.filter((c) => c.setId === setId) : [];
    const fromPriors = priors.cards.filter((c) => c.setId === setId);
    const small = port.bySet && !vectorElsewhere ? await port.bySet(setId) : [];
    const wholeSet = small.length > 0 && small.length <= SMALL_SET_MAX ? small : [];
    if (fromVector.length === 0 && wholeSet.length === 0) {
      // Exactly the old rung: the hash's cards in the set, as `prior-only`.
      if (fromPriors.length > 0) return done('prior-only', fromPriors, false);
    } else {
      const seen = new Set<string>();
      const list = [...fromVector, ...fromPriors, ...wholeSet].filter((c) => !seen.has(c.cardId) && !!seen.add(c.cardId));
      if (list.length > 0) return done('badge-set', list, false);
    }
  }

  // ── Rung 3 — number + denominator. 63.4% unique, mean 1.5, max 14. ────────
  // This is what carries the pre-2023 77% of the catalogue, where no badge
  // exists to read. `014/198` lands here with exactly two candidates.
  if (numeric != null && denominator != null) {
    const hits = await port.byNumberAndDenominator(numeric, denominator);
    if (hits.length === 1) {
      return done('number+denominator', hits, !priorsContradict(hits[0]!, priors, opts));
    }
    if (hits.length > 1) {
      // ── Rung 4 — + name. 99.6% unique. ───────────────────────────────────
      if (nameRead) {
        const narrowed = narrowByName(hits, nameRead);
        if (narrowed.length > 0) {
          const sole = narrowed.length === 1 ? narrowed[0]! : null;
          return done('name+number', narrowed, sole != null && !priorsContradict(sole, priors, opts));
        }
        // A name was read and NONE of the keyed cards carries it. One of the
        // two reads is wrong, and the benchmark says it is usually the number
        // (a dropped digit: `03/182` for `063/182`). So the name rungs below
        // get their turn; these candidates are kept for the end in case the
        // name was the bad read after all.
        keyedButUnnamed = hits;
      } else {
        // Several candidates and nothing to separate them. Hand them all back,
        // ordered by whatever the priors thought, and say plainly it is not
        // confident — this is the `014/198` Steenee-or-Floragato case, which
        // phash separates trivially and OCR cannot.
        return done('number+denominator', hits, false);
      }
    }
    // Zero hits: the denominator was misread, or the pair is genuinely absent.
    // Fall to rung 5, which drops the denominator entirely.
  }

  // ── Rung 5 — name + number, no usable denominator. 94.3% unique. ──────────
  // §7.3 accepts this rung "only with phash agreement", which is what the
  // contradiction test enforces: a sole candidate the priors never nominated,
  // while they were confidently sure of something else, is not accepted.
  if (numeric != null && nameRead) {
    const narrowed = narrowByName(await port.byNumber(numeric), nameRead);
    if (narrowed.length > 0) {
      const sole = narrowed.length === 1 ? narrowed[0]! : null;
      return done('name+number', narrowed, sole != null && !priorsContradict(sole, priors, opts));
    }
  }

  // ── Rung 5b — the NAME ALONE, as a family rather than as a filter ─────────
  //
  // THE 2026-09-07 DEFECT, and the whole of the fix. A toploadered card shows
  // its title and hides its bottom strip, so this is the read the ladder gets
  // most often when it gets an incomplete one: a name, no number, no
  // denominator, no badge. Every rung above needs a numeric key and declines.
  //
  // What used to happen next was rung 7 — filter the phash priors by the name —
  // and a filter can only ever hand back cards the HASH already nominated. When
  // the hash has failed (which is why we are down here at all) its top-25 holds
  // no card of that name, the filter empties, and the reader was shown the
  // hash's near-random list under a hint chip reading `read "Ultra Ball"`.
  //
  // The catalogue knows every card named Ultra Ball. So the name is used as a
  // LOOKUP and not as a sieve, and what it finds is a family, which is not a
  // card — same rule as rung 9, same shape, same `matched: false`:
  //
  //   one family, one printing, read at tier 0 or 1  → confident.
  //   anything else                                  → its printings, best
  //                                                    first, claiming nothing.
  //
  // WHY THE TIER MATTERS FOR CONFIDENCE AND NOWHERE ELSE. Tier 2 is the fuzzy
  // budget — an edit or two on a long name — and it is a guess about what the
  // letters WERE. A guess may put candidates in front of a person; it may not
  // name a card, even when it happens to land on a family with a single
  // printing, because "the only card within two edits of what I think I read"
  // is not the same claim as "the card whose name I read".
  //
  // AND WHY IT SITS ABOVE THE VECTOR RUNG. For the reason rungs 3, 4 and 5 do:
  // once a printed field has produced a candidate set, that set is the answer
  // and the vector's contribution to it is agreement (`corroborate`), not a
  // competing list. A vector that likes one of these Ultra Balls makes the
  // answer confident; a vector that likes something else is a disagreement, and
  // §7.4's rule for a disagreement is silence — the candidates go to the reader
  // unclaimed.
  // (`lookupName` is the one memoised `byName` call per request, shared with
  // the post-climb reviews; it returns nothing for a port without `byName` or
  // a read shorter than `MIN_NAME_PROBE`, and the rung then declines.)
  if (nameRead) {
    const narrowed = narrowByNameFamily(await lookupName(), nameRead);
    if (narrowed.length > 0) {
      // Every survivor is at the same tier — that is `narrowByName`'s
      // contract — so any of them reports it.
      const tier = nameTier(nameRead, narrowed[0]!.name);
      // THE DROPPED-DIGIT RUNG. A denominator read beside a name the
      // catalogue knows: the printings of that name in sets of exactly that
      // size. One is a card; several are a short family; none means the
      // denominator was the bad read, and the family below stands as before.
      if (denominator != null && port.officialCounts && tier != null && tier <= 1) {
        const counts = await port.officialCounts([...new Set(narrowed.map((c) => c.setId))]);
        const inDen = narrowed.filter((c) => counts.get(c.setId) === denominator);
        if (inDen.length === 1 && !priorsContradict(inDen[0]!, priors, opts)) {
          return done('name+denominator', inDen, true);
        }
        if (inDen.length > 1) return familyDone('name+denominator', rank(inDen, priors.distance, evidence.similarity), null);
      }
      const families = new Set(narrowed.map((c) => c.name)).size;
      const ranked = rank(narrowed, priors.distance, evidence.similarity);
      const sole = families === 1 && narrowed.length === 1 && tier != null && tier <= 1 ? narrowed[0]! : null;
      return familyDone('name-family', families > 1 ? capNameFamilies(ranked) : ranked, sole);
    }
  }

  // The number + denominator pair the name argued with, now that the name has
  // had its turn and named nothing the catalogue knows: the read key's own
  // candidates, exactly as rung 4 returned them before (and corroboratable by
  // the vector exactly as before). Returned HERE, above rung 9 and the vector
  // rung, so neither of those can now override a printed key they could not
  // override before.
  if (keyedButUnnamed) return done('number+denominator', keyedButUnnamed, false);

  // ── Rung 9 — the card's own body text. Escalation, and never a printing. ──
  //
  // Last of the rungs that can name anything, and it runs only because every
  // rung above it declined to return: a badge, a number or a name that resolved
  // has already left this function, so body text can never override one. That
  // ordering is the house ruling (2026-09-06), not an implementation detail —
  // the text on a card is the WEAKEST identity evidence it carries, because it
  // is the evidence every reprint shares.
  //
  // It sits ABOVE rungs 6/7/8 rather than below because those never name a card
  // either; they hand the phash answer back, filtered. A rung that can produce
  // a family has more to say than a filter, so it is asked first — and when it
  // refuses, which is most of the time, control falls through to exactly the
  // code that ran before this rung existed.
  //
  // CROSSWALK §7.3 stops at rung 8 and contemplates no text rung at all; §7.4's
  // note names a set-symbol classifier as the sequel for the pre-2023 77%. This
  // is a different escalation with a different ceiling, and it is numbered 9
  // because the ladder is append-only.
  const family = await resolveFamilyText(fields.bodyLines, port);
  // Exactly one printing, or nothing certain. That is the whole rung, and it is
  // `familyDone`'s rule verbatim — the same one rung 5b answers by, because the
  // two rungs are the same fact found two ways.
  if (family) return familyDone('family-text', family, family.length === 1 ? family[0]! : null);

  // ── The image rung — the vector, with nothing to lean on ──────────────────
  //
  // This is where the 2026-09-04 ruling's "identity is an embedding against
  // pgvector" actually lands, and it is deliberately the LAST rung that can
  // name a card rather than the first. Everything above it read something
  // PRINTED — a badge, a number, a name, the card's own sentences — and a
  // printed key is a different kind of evidence from a distance in a learned
  // space, not a weaker score of the same kind. The vector answers when the
  // print did not.
  //
  // It sits above rungs 6/7/8 for the reason rung 9 does: those never name a
  // card, they hand the hash's list back filtered. On the 19-frame ground truth
  // the vector put the right card first on 10 of the 10 answerable frames and
  // the hash on 2, so preferring the hash's list here would be preferring the
  // measurably worse of two answers to the same question.
  //
  // Silence over lies, in three steps:
  //   * decisive       → name it. `simMin` and `marginMin`, exactly as measured.
  //   * near-exact hash agrees → name it. Two independent signals, one card;
  //     this is the demoted hash's whole remaining job on the identity path.
  //   * merely showable → hand the candidates over and claim NOTHING. Better
  //     evidence than the hash's list, and still not an answer.
  if (vector?.cardId && evidence.vectorCards.length > 0) {
    if (vector.decisive) return done('vector', evidence.vectorCards, true, false);
    if (signals.phashNearExact === vector.cardId) {
      return done('corroborated', evidence.vectorCards, true, false);
    }
    // WI-7d: not sure of the card, but sure of its FAMILY (a basic energy's
    // type, or a picture several printings share): name the family.
    if (familyOn) {
      const typ = typeGroup(vector.cardId);
      if (sureOf(typ) && hashAllowsGroup(typ)) {
        const fam = await familyAnswer('vector', vector.cardId, null);
        if (fam) return fam;
      }
    }
    return done('vector', evidence.vectorCards, false, false);
  }

  // ── Rungs 6/7/8 — never a key, only a filter ──────────────────────────────
  // A number alone leaves a mean of 66 candidates and a name alone 4.7 (114 for
  // Pikachu). Neither is ever sufficient, so neither gets to name a card: they
  // narrow the phash candidates and nothing more, and the answer stays the
  // existing scan path's, unchanged and unconfident.
  //
  // Rung 7 — the name filter — is REACHED FAR LESS OFTEN since rung 5b, and the
  // cases left to it are the ones where the name really did contribute nothing:
  // a read no catalogue name comes within two edits of, a read shorter than
  // `MIN_NAME_PROBE`, or a port with no `byName`. Those are exactly the cases in
  // which filtering the priors is all a name is worth, so the rung stays and
  // keeps its old meaning rather than being deleted along with the defect.

  let filtered = priors.cards;
  if (numeric != null) filtered = filtered.filter((c) => c.numberNumeric === numeric);
  if (nameRead) filtered = filtered.filter((c) => nameTier(nameRead, c.name) != null);
  // Corroboratable only when OCR actually contributed a constraint that some
  // candidate satisfies. With neither a number nor a name this list is the raw
  // phash ranking, and agreement with it is not evidence of anything.
  const ocrNarrowed = (numeric != null || nameRead != null) && filtered.length > 0;
  return done('prior-only', filtered.length > 0 ? filtered : priors.cards, false, ocrNarrowed);
  };

  const out = await climb();
  // The two reviews below never both apply: one looks only at a CONFIDENT key,
  // the other only at an unconfident climb. One expression and no early
  // return, so a step that must see EVERY answer after the reviews (the
  // printing guard of PR #294, `openThePrinting(reviewed, …)`) goes between
  // these two lines and cannot be bypassed by a confident one.
  const reviewed = out.confident
    ? await letTheNameQuestionTheKey(out)
    : opts.fusion
      ? await letDecisiveVectorSpeak(out)
      : out;
  const named = reviewed.confident || reviewed.open ? reviewed : await nameTheFamily(reviewed);
  const held = await holdForTheUnindexed(named);
  return opts.artSiblings ? await openThePrinting(held, opts.artSiblings) : held;

  /**
   * THE NAME AND THE PICTURE AGREE ON A FAMILY (WI-7d). An unconfident
   * name-family climb ("Grass Energy" read off an older energy, "Energy
   * Retrieval" off a card whose strip was not read) is named at family level
   * when the vector's top-1 is in it and either
   *   - every printing the name found lies in that top-1's type group, and the
   *     vector is showable for it (two signals on one family), or
   *   - the vector is sure of that group (decisive as a group) and the whole
   *     group is among the name's printings.
   */
  async function nameTheFamily(o: ResolveOutcome): Promise<ResolveOutcome> {
    if (!familyOn || o.resolvedBy !== 'name-family' || !vector?.showable || !vector.cardId) return o;
    const typ = typeGroup(vector.cardId);
    if (typ.length < 2 || !hashAllowsGroup(typ)) return o;
    const ids = o.matches.map((m) => m.cardId);
    if (!ids.includes(vector.cardId)) return o;
    const inGroup = new Set(typ);
    const allInGroup = ids.every((id) => inGroup.has(id)) && groupVerdict(vm, typ, opts.fusion!.modelId).showable;
    const groupInName = sureOf(typ) && typ.every((id) => ids.includes(id));
    if (!allInGroup && !groupInName) return o;
    return (await familyAnswer(o.resolvedBy, vector.cardId, null)) ?? o;
  }

  /**
   * THE IMAGE INDEX ONLY KNOWS WHAT IT HOLDS.
   *
   * The owner's 2026-11-25 field test was all Delta Reign (me06), a set with no
   * vector at all. A Masquerain from it was read `Masquerain`, and the closest
   * Masquerain the index held was Obsidian Flames' sv03-007. The name agreed
   * with the picture, so the ladder called it 'corroborated' and named the
   * wrong card with confidence. Name and picture are not independent there:
   * both say "a Masquerain", and only the index's blind spot chose which.
   *
   * So an answer the image decided is held whenever a namesake of its lead sits
   * in a set the index has not seen (`unindexedNamesakes`). The catalog refresh
   * now indexes every new set the day it is imported (`scan:topup`). This is the
   * guard for the days in between, and for whatever else slips.
   */
  async function holdForTheUnindexed(o: ResolveOutcome): Promise<ResolveOutcome> {
    if (o.open) {
      // A family named by the picture is held the same way: a namesake the
      // index has not seen could be the card, so the family is not named.
      const lead = o.matches[0];
      if (!lead || !port.unindexedNamesakes || (await port.unindexedNamesakes(lead)) === 0) return o;
      const { open: _open, ...rest } = o;
      return rest;
    }
    if (!o.confident || (o.resolvedBy !== 'vector' && o.resolvedBy !== 'corroborated')) return o;
    const lead = o.matches[0];
    if (!lead || !port.unindexedNamesakes) return o;
    return (await port.unindexedNamesakes(lead)) > 0 ? { ...o, confident: false } : o;
  }

  /**
   * A CONFIDENT PICTURE IS NOT A CONFIDENT PRINTING (artFamilies.ts). On the
   * owner's verified photos (2026-10-10) this is the difference between 24 and
   * 5 confident-wrong answers out of ~160: 19 of them were the right card in
   * the wrong printing — Base Set named as Base Set 2 or Legendary Collection —
   * decided by the vector, the hash, or a name every printing carries. The
   * answer stays `matched` (the card IS identified); it stops being
   * `confident`, says so (`printingOpen`), and the printings the reader
   * chooses between go first.
   */
  async function openThePrinting(
    prev: ResolveOutcome,
    siblingsOf: (cardId: string) => readonly string[],
  ): Promise<ResolveOutcome> {
    if (!prev.confident) return prev;
    const top = prev.matches[0];
    if (!top) return prev;
    // A PRINTED NUMBER SHARED WITH A REPRINT. Celebrations Classic Collection
    // prints its originals' numbers (its Charizard says 4/102, like Base Set's)
    // while the catalogue numbers it CC002 — so a number lookup can only ever
    // find the original, and a printed key "decides" between cards it cannot
    // tell apart. Those twins stay open even after a printed key.
    const twins = opts.printedTwins?.(top.cardId) ?? [];
    const keyed = PRINTED_KEYS.has(prev.resolvedBy);
    if (keyed && !twins.length) return prev;
    const siblings = keyed ? twins : siblingsOf(top.cardId);
    const mates = keyed ? [] : (opts.typeMates?.(top.cardId) ?? []);
    if (!siblings.length && !mates.length) return prev;
    const have = new Set(prev.matches.map((m) => m.cardId));
    // THE KEY ALREADY RULED THE SIBLINGS OUT. A vector that broke a tie inside
    // a printed key's list — `87/114` is bw1-87 or xy11-87, two different
    // pictures — chose between cards the key allowed, and a same-art sibling
    // the key did NOT allow (2011bw-12 prints another number) is no rival.
    // `keyedBy` guarantees `matches` is that whole keyed list. A sibling IN
    // the list means the key could not tell the two printings apart, and the
    // vector cannot either: that one stays open.
    if (
      !keyed &&
      prev.keyedBy &&
      PRINTED_KEYS.has(prev.keyedBy) &&
      !siblings.some((id) => have.has(id)) &&
      !mates.some((id) => have.has(id)) &&
      !twins.length
    )
      return prev;
    const missing = siblings.filter((id) => !have.has(id));
    const hydratedRows = missing.length ? await port.byIds(missing) : [];
    const family = new Set(siblings);
    const listed = prev.matches.slice(1).filter((m) => family.has(m.cardId));
    const rest = prev.matches.slice(1).filter((m) => !family.has(m.cardId));
    // Listed and hydrated siblings ranked together, so the reader's choice is
    // in evidence order whichever of the two lists a sibling came from.
    const open = rank([...listed, ...hydratedRows], priors.distance, evidence.similarity);
    // A basic energy's other printings of its type come LAST, and only those
    // not already listed: the list above is exactly what the reader would see
    // without them, and these fill whatever slots it leaves.
    const shown = new Set([top.cardId, ...open.map((m) => m.cardId), ...rest.map((m) => m.cardId)]);
    const extra = mates.filter((id) => !shown.has(id) && !family.has(id));
    const mateRows = extra.length ? rank(await port.byIds(extra), priors.distance, evidence.similarity) : [];
    return {
      ...prev,
      confident: false,
      printingOpen: true,
      // WI-7d: one shape for "identified, printing open", whoever reached it.
      open: openLabel(top),
      // The same cut `done` makes, keeping the card it pinned: a number's
      // reading the name questioned, on a list the siblings now lengthen
      // (Astra's review of the #297 merge).
      matches: mates.length
        ? familyList([top, ...open, ...rest, ...mateRows], new Set([top.cardId, ...siblings, ...mates]), prev.pinned)
        : capKeeping([top, ...open, ...rest, ...mateRows], prev.pinned),
    };
  }

  /**
   * A CONFIDENT PRINTED NUMBER THAT THE PRINTED NAME ARGUES WITH.
   *
   * The owner's verified photos, 2026-10-10: a Charizard ex secret rare,
   * sv03-223, printed `223/197`. OCR read the title `Charizare` and the strip
   * `23/197`, with the leading digit dropped, and `23/197` is a real card.
   * sv03 is the only 197-card set, so rung 3 found exactly one card, sv03-023
   * Capsakid, and returned it CONFIDENT. Meanwhile the vector was decisive for
   * sv03-223 and the title agreed with Charizard ex, not with Capsakid. The
   * dropped-digit fixes (`name+denominator`, `letDecisiveVectorSpeak`) both
   * assume the bad number names nothing or several cards. When it lands on
   * exactly one real card, the climb ends confident and neither is reached.
   *
   * So a confident answer keyed on the NUMBER (rung 1 or rung 3, one card) is
   * reviewed when the read name does not agree with that card AND something
   * shows the name pointing at a DIFFERENT card:
   *
   *   1. The picture. The vector is decisive for another card V, and the read
   *      name agrees with V's name. The title and the picture name V, against
   *      the number. If V also fits a field of the key that was not in doubt,
   *      then only one printed field is contradicted and V is the answer:
   *      'corroborated', the claim `letDecisiveVectorSpeak` makes. "Fits" means
   *      V carries the number read, or V is in the badge's set, or (for a
   *      number+denominator key only) V's set prints the denominator read. If V
   *      fits none of them, that would mean two printed fields were both
   *      misread, so the reader is asked, with both cards.
   *   2. The title alone. The read is a catalogue name, exactly or without its
   *      rule-box suffix (tier 0 or 1), of a card in a set of the denominator
   *      read (for a badge+number key: in the badge's own set). Name and
   *      denominator then name another card, against number and denominator.
   *      The shared denominator cannot settle that, so the answer becomes a
   *      question carrying both readings. (A vector top-1 inside that list
   *      still corroborates, as on any key-narrowed list.)
   *
   * A BADGE NAMES ONE SET. For a badge+number key, a card from another set of
   * the same size fits nothing the badge did not already pin: `PAR 161/182`
   * read with the title `Team Rocket's Giovanni` (a card only sv10 prints, also
   * 182 cards) must not demote sv04-161, and with a decisive picture of
   * sv10-174 must not overrule the badge AND the number on the strength of the
   * denominator they share. So such a card is neither a rival in branch 2 nor
   * a fit in branch 1.
   *
   * DISAGREEMENT ALONE CHANGES NOTHING. OCR garbles titles all the time
   * (`Polcemon`, `sic Pokemot`, `Erobvtfrom Yudg rNilena`), and a garbled title
   * must never cost a correct number its confidence. Every branch therefore
   * needs the name to AGREE with some other card, which garbage does not. Nor
   * is a piece of the keyed card's OWN name a disagreement: `Charizard EX` off
   * `M Charizard EX` (`readIsFragmentOf`). Nor does the vector review a key by
   * itself (fuse.ts rule 1): with no name read, or a name that agrees with the
   * keyed card, the key stands exactly as before.
   */
  async function letTheNameQuestionTheKey(prev: ResolveOutcome): Promise<ResolveOutcome> {
    if (!nameRead || (prev.resolvedBy !== 'number+denominator' && prev.resolvedBy !== 'badge+number')) return prev;
    const keyed = prev.matches.length === 1 ? prev.matches[0]! : null;
    if (!keyed || nameAgrees(nameRead, keyed.name)) return prev;
    // The keyed card's own title with a word lost (`Charizard EX` off `M
    // Charizard EX`, `Kyogre` off `Primal Kyogre`) is not a different card.
    if (readIsFragmentOf(nameRead, keyed.name)) return prev;
    // An image signal agreeing with the keyed card is the picture siding with
    // the number. The title is then the odd one out. SHOWABLE is enough: it is
    // the bar `corroborate` uses for agreement, and a vector whose own top-1
    // IS the keyed card is agreement, not a vote to be outweighed. (Otherwise
    // branch 2 below would demote the key, or relabel it 'corroborated' when the
    // vector was also separated, for the very card the number named.)
    if (signals.phashNearExact === keyed.cardId) return prev;
    if (vector?.showable && vector.cardId === keyed.cardId) return prev;
    // For a badge+number key, the one set every reading must be in.
    const badgeSet = prev.resolvedBy === 'badge+number' ? (badge.code?.setId ?? null) : null;

    // 1. The picture and the title, on one other card.
    const lead =
      vector?.decisive && vector.cardId ? evidence.vectorCards.find((c) => c.cardId === vector.cardId) : undefined;
    if (lead && nameAgrees(nameRead, lead.name) && !(await readIsAnotherCardsName(lead))) {
      const hashAllows = signals.phashNearExact == null || signals.phashNearExact === lead.cardId;
      const [ledBy] = rank([lead], priors.distance, evidence.similarity);
      const [kept] = rank([keyed], priors.distance, evidence.similarity);
      if (hashAllows && (await fitsTheKey(lead, badgeSet))) {
        return { matched: true, confident: true, resolvedBy: 'corroborated', matches: [ledBy!, kept!], badge };
      }
      return {
        matched: true,
        confident: false,
        resolvedBy: prev.resolvedBy,
        matches: rank([keyed, lead], priors.distance, evidence.similarity),
        badge,
      };
    }

    // 2. The title and the denominator, naming another card.
    if (denominator != null && port.officialCounts) {
      // Tier 0 OR 1, not just the best tier `narrowByName` keeps: a read of
      // `Charizard` reaches the base-set Charizard at tier 0 and Charizard ex at
      // tier 1, and the denominator decides between them, not the suffix OCR
      // so often drops.
      const named = (await lookupName()).filter((c) => {
        const tier = nameTier(nameRead, c.name);
        return tier != null && tier <= 1 && c.cardId !== keyed.cardId && (badgeSet == null || c.setId === badgeSet);
      });
      if (named.length > 0) {
        // The badge's set already passed the denominator cross-check in
        // `resolveBadge`, so its cards need no second look at the count.
        const counts = badgeSet == null ? await port.officialCounts([...new Set(named.map((c) => c.setId))]) : null;
        const rivals = counts ? named.filter((c) => counts.get(c.setId) === denominator) : named;
        // The keyed card is pinned through the `MAX_MATCHES` cut: a big name
        // family (Pikachu in 128-card sets is 34 cards) must not crowd out the
        // reading the number gave.
        if (rivals.length > 0) return done(prev.resolvedBy, [keyed, ...rivals], false, true, keyed.cardId);
      }
    }
    return prev;
  }

  /**
   * Does `card` fit a printed field of the key other than the one in doubt?
   * `badgeSet` is set for a badge+number key, whose badge already names the
   * set: there, sharing only the denominator with it fits nothing.
   */
  async function fitsTheKey(card: CatalogCard, badgeSet: string | null): Promise<boolean> {
    if (numeric != null && card.numberNumeric === numeric) return true;
    if (badge.code && card.setId === badge.code.setId) return true;
    if (badgeSet != null) return false;
    if (denominator == null || !port.officialCounts) return false;
    return (await port.officialCounts([card.setId])).get(card.setId) === denominator;
  }

  /**
   * Is the read, exactly, the name of some catalogue card, while not `lead`'s
   * name? If so it was very likely read right, and is not a damaged `lead`. The
   * one damage still forgiven is a lost owner prefix (`Quilava` off `Ethan's
   * Quilava`). `Marill` is a card, so a picture of Azumarill does not make the
   * read a clipped `Azumarill`, and `Nidorina` is not a misread `Nidorino`.
   */
  async function readIsAnotherCardsName(lead: CatalogCard): Promise<boolean> {
    if (!nameRead || nameTier(nameRead, lead.name) === 0) return false;
    const exact = (await lookupName()).some((c) => nameTier(nameRead, c.name) === 0);
    return exact && !ownerPrefixed(nameRead, lead.name);
  }

  /** The catalogue's cards for the read name, fetched at most once per request
   *  however many of rung 5b and the two reviews ask. Empty when the port has
   *  no name lookup or the read is too short to look up. */
  function lookupName(): Promise<CatalogCard[]> {
    const probe = nameRead ? planNameProbe(nameRead) : null;
    if (!probe || !port.byName) return Promise.resolve([]);
    return (nameLookup ??= port.byName(probe));
  }

  /**
   * A DECISIVE IMAGE MATCH IS NOT SILENCED BY AN UNSURE READ.
   *
   * The ladder puts printed keys above the vector, and where a key RESOLVED that
   * stays absolute (rule 1 in `done`). But an UNCONFIDENT rung used to end the
   * climb too, so a key that merely narrowed — usually to the wrong cards — hid
   * a decisive vector that was right. Scan benchmark, 2026-10-09, 256 real
   * crops: 9 captures whose vector was decisive AND correct were sent to the
   * reader because OCR read `03/182` for `063/182` (rung 3 named two wrong
   * cards), or `Quilava` off `Ethan's Quilava` (rung 5b named the wrong family).
   *
   * So, after an unconfident climb, a decisive vector whose card the PRINTED
   * NAME agrees with is the answer: two independent signals, the picture and
   * the title, naming one card — 'corroborated', the same claim `corroborate`
   * makes, reached from the other side. (`nameAgrees` is wider than `nameTier`
   * because OCR's habitual damage to a title is losing a word at one end.)
   *
   * Nothing else changes. With no name read, an unconfident key that disagrees
   * with the vector stays a disagreement and stays silent (fuse.test.ts §3);
   * with a name that disagrees, the reader is asked. In both cases the vector's
   * card is not added to a list it did not come from.
   */
  async function letDecisiveVectorSpeak(prev: ResolveOutcome): Promise<ResolveOutcome> {
    if (prev.confident || !vector?.decisive || !vector.cardId || !nameRead) return prev;
    // Not after a rung where TWO printed keys already agreed on a card and only
    // the hash's contradiction kept it unconfident: a picture of a different
    // printing of the same name must not overrule a name and a number that
    // agree with each other.
    if (prev.resolvedBy === 'badge+number' || prev.resolvedBy === 'name+number' || prev.resolvedBy === 'name+denominator') {
      return prev;
    }
    // The veto `corroborate` applies too: a near-exact hash naming a different
    // card is a disagreement, and the answer to a disagreement is silence.
    if (signals.phashNearExact && signals.phashNearExact !== vector.cardId) return prev;
    const lead = evidence.vectorCards.find((c) => c.cardId === vector.cardId);
    if (!lead || !nameAgrees(nameRead, lead.name)) return prev;
    // A read that is ITSELF a real card name was very likely read right, so
    // the only damage forgiven is a lost owner prefix. See the helper.
    if (await readIsAnotherCardsName(lead)) return prev;
    // And not when a PRINTED NUMBER named a card the printed name also agrees
    // with: `Barraskewda 049/198` keyed sv01-049 and only the hash's veto kept
    // it unconfident, so a decisive picture of the OTHER Barraskewda is a
    // printing disagreement, not a misread — the reader decides. (When the name
    // agrees with none of the keyed cards, the number was the bad read, and the
    // picture the name supports is the answer: that is the case this exists for.)
    // (The three rungs that key on the name as well already returned above.)
    if (
      prev.resolvedBy === 'number+denominator' &&
      prev.matches.some((m) => m.cardId !== lead.cardId && nameAgrees(nameRead, m.name))
    ) {
      return prev;
    }
    const ranked = rank([lead], priors.distance, evidence.similarity);
    const matches = [...ranked, ...prev.matches.filter((m) => m.cardId !== lead.cardId)].slice(0, MAX_MATCHES);
    return { matched: true, confident: true, resolvedBy: 'corroborated', matches, badge };
  }
}

/**
 * Rung 9's whole body, kept out of `resolveCard` because it is the only rung
 * with a two-query shape and four different ways of declining.
 *
 * Returns EVERY printing of the winning family — from `byFamilyKey`, not from
 * the prefilter's slice — as plain `CatalogCard`s. 🔴 The strip on the way out
 * is not tidiness: `rank()` spreads whatever it is handed into the response,
 * and a `FamilyTextCard` carries the whole token bag. Handing those straight
 * through would put a card's normalised text into every match object, which is
 * both a payload nobody asked for and a comparison form leaking out of the
 * layer that owns it.
 *
 * Every `return null` below is a graceful skip, and none of them is an error:
 *
 *   - no body lines: the normal case.
 *   - the port has no text lookups: `card_text` is absent or the deployment
 *     predates migration 049. Rung 9 costs nothing and the ladder is unchanged.
 *   - the read is shorter than the shared-token floor it would have to clear:
 *     refused before a query rather than after one.
 *   - `chooseFamily` refused: too few shared tokens, too low a score, or two
 *     families too close to separate.
 */
async function resolveFamilyText(
  bodyLines: readonly string[] | undefined,
  port: CatalogPort,
): Promise<CatalogCard[] | null> {
  if (!bodyLines || bodyLines.length === 0) return null;
  if (!port.byTextTokens || !port.byFamilyKey) return null;

  const read = readTokens(bodyLines);
  // A read carrying fewer tokens than the winner would have to SHARE cannot be
  // accepted by any pool, so the query is skipped rather than run and thrown
  // away. Same constant as the decision uses — not a second, looser guess.
  if (read.length < MIN_SHARED_TOKENS) return null;
  const probe = planProbe(read);
  if (probe.tokens.length < probe.minOverlap) return null;

  const pool = await port.byTextTokens(probe.tokens, probe.minOverlap);
  const decision = chooseFamily(read, pool);
  if (!decision.family) return null;

  const printings = await port.byFamilyKey(decision.family.familyKey);
  // Falling back to the pool's members would be wrong if it were ever reached
  // with a short list — but it is only reached when the second query found
  // NOTHING, which means the fingerprint index moved under us mid-request. The
  // pool's members are then the honest remainder, and they are still the same
  // family.
  const family = printings.length > 0 ? printings : decision.family.cards;
  return family.map(({ familyKey: _k, tokens: _t, ...card }: FamilyTextCard) => card);
}

/**
 * Do the priors argue against a sole candidate the ladder produced?
 *
 * Only in one shape: phash is confidently sure of a DIFFERENT card, and the
 * card the key nominated is not anywhere in its list. If the candidate appears
 * in the priors at all, phash saw it and merely ranked it lower — which is the
 * expected, designed outcome (§7.4: a same-art reprint at distance 1-6 is
 * exactly what the printed key exists to overrule) and not a disagreement.
 *
 * Never consulted for rung 1, which needs no confirmation, or for a rung that
 * ended with more than one candidate, which is already not confident.
 */
function priorsContradict(sole: CatalogCard, priors: Priors, opts: ResolveOptions): boolean {
  const best = priors.best;
  if (!best || best.distance == null) return false;
  if (best.distance > opts.phashConfidentMax) return false;
  if (best.cardId === sole.cardId) return false;
  return !priors.distance.has(sole.cardId);
}

/**
 * Turn both id lists into rows, in ONE query.
 *
 * Contract B2 is why the two are hydrated together rather than by two obvious
 * little functions: `priorMatches` and `vectorMatches` are both bare card ids
 * and both need the same columns, so asking twice would double this endpoint's
 * connection cost for no information. The union is deduped, which also means a
 * card both signals nominated — the interesting case — is fetched once.
 */
async function hydrateEvidence(
  priorMatches: readonly PriorMatch[],
  vectorMatches: readonly VectorMatch[],
  port: CatalogPort,
): Promise<Evidence> {
  const distance = new Map<string, number>();
  for (const p of priorMatches) {
    const prev = distance.get(p.cardId);
    if (prev == null || p.distance < prev) distance.set(p.cardId, p.distance);
  }
  const similarity = new Map<string, number>();
  for (const v of vectorMatches) {
    const prev = similarity.get(v.cardId);
    if (prev == null || v.similarity > prev) similarity.set(v.cardId, v.similarity);
  }

  const ids = [...new Set([...distance.keys(), ...similarity.keys()])];
  if (ids.length === 0) {
    return { priors: { distance, cards: [], best: null }, similarity, vectorCards: [] };
  }

  const rows = await port.byIds(ids);
  // A signal naming a card the catalogue does not have is dropped rather than
  // faked: it is a stale client or a re-keyed set, and inventing a row for it
  // would put a card id in the response that resolves to nothing.
  const byId = new Map(rows.map((r) => [r.cardId, r]));

  // 🔴 `priors.cards` and `priors.best` must stay EXACTLY what they were before
  // the vector existed: `priorsContradict` reads `best`, and letting a
  // vector-only card become the "best prior" would make the hash appear to
  // contradict something it never saw. So the priors are built from the phash
  // ids alone, and `rank` is given no similarity map for that ordering.
  const priorRows = [...distance.keys()].map((id) => byId.get(id)).filter((r): r is CatalogCard => r != null);
  const cards = rank(priorRows, distance, EMPTY_SIMILARITY);

  // The vector's own order, which is the search's: descending similarity.
  const vectorCards = vectorMatches
    .map((v) => byId.get(v.cardId))
    .filter((r): r is CatalogCard => r != null);

  return { priors: { distance, cards, best: cards[0] ?? null }, similarity, vectorCards };
}

const EMPTY_SIMILARITY: ReadonlyMap<string, number> = new Map();

/**
 * Order the answer.
 *
 * WITH NO VECTOR EVIDENCE — every call before the embedding matcher existed,
 * and every call while it is switched off — this is unchanged: cards the priors
 * nominated come first by ascending phash distance, and everything the priors
 * never saw follows in stable catalogue order, so a key-only answer is still
 * deterministic.
 *
 * WITH VECTOR EVIDENCE, similarity sorts ahead of distance, and that is the
 * demotion in `rank`'s own terms. Both signals are re-rankers over a set some
 * key already chose; when both have an opinion about the same list, the better
 * measured one goes first. On the 19-frame ground truth against a 6,464-card
 * gallery the vector's top-1 was right 10 times out of 10 answerable and the
 * hash's twice, so ordering by the hash while holding the vector's answer would
 * be showing the reader the worse guess on purpose. The distance rules are
 * untouched beneath it and still break ties among cards the vector never saw.
 */
function rank(
  cards: readonly CatalogCard[],
  distance: ReadonlyMap<string, number>,
  similarity: ReadonlyMap<string, number> = EMPTY_SIMILARITY,
): RankedCard[] {
  return cards
    .map((c) => ({ ...c, distance: distance.get(c.cardId) ?? null, similarity: similarity.get(c.cardId) ?? null }))
    .sort((a, b) => {
      if (a.similarity != null && b.similarity != null && a.similarity !== b.similarity) {
        return b.similarity - a.similarity;
      }
      if (a.similarity != null && b.similarity == null) return -1;
      if (a.similarity == null && b.similarity != null) return 1;
      if (a.distance != null && b.distance != null && a.distance !== b.distance) return a.distance - b.distance;
      if (a.distance != null && b.distance == null) return -1;
      if (a.distance == null && b.distance != null) return 1;
      if (a.setId !== b.setId) return a.setId < b.setId ? -1 : 1;
      const an = a.numberNumeric ?? Number.MAX_SAFE_INTEGER;
      const bn = b.numberNumeric ?? Number.MAX_SAFE_INTEGER;
      if (an !== bn) return an - bn;
      return a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0;
    });
}
