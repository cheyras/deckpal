---
date: "2026-12-06"
title: "Deck boxes ship their art, feature attackers, use full energy glyphs"
decided_by: "@cheyras (Tack review 2026-12-06, /decks pins 1-16; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["web", "deck-art", "deploy"]
supersedes: []
---
## 2026-12-06 — Deck boxes ship their art, feature attackers, use full energy glyphs
**Decided by:** @cheyras, through the 2026-12-06 Tack review of /decks (pins 1-16). Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:**
1. The generated deck-box art (`apps/web/src/components/deckArt/art/*.webp`) is a
   deploy input. `.vercelignore` re-includes it with the same negation `.gitignore`
   already has. The web build fails (`check-precache.mjs`) if any output file
   that `MANIFEST.json` lists (every density of every art id) has no hashed file
   in `dist/assets`, and
   `scripts/check-deploy-assets.mjs` fails if either ignore file drops it.
2. The cards shown on a deck box are chosen by a general rule, with no per-deck
   overrides:
   - Pokemon named in the deck title come first, in title order. A named card can
     be written with or without its rule-box suffix, an owner prefix or a regional
     or Mega prefix. A card's own full name (with or without the rule-box suffix)
     wins over another card's shortened alias: in "Zoroark / N's Zoroark ex" the
     first "Zoroark" is the plain Zoroark. An alias counts only where no card is
     named in full.
   - Next come attackers, ranked by attack value. A "+" attack counts as base plus
     its stated bonus. Other scaling attacks count at least 120.
   - Engines are never featured while an attacker exists. An engine is a card with
     an activated ability, no scaling attack and a best attack under 150.
   - Pre-evolutions are never featured.
   - The second card must score at least 0.3 of the first. Pokemon named in the
     title are exempt, because the owner's naming is the intent.
   - A card with no catalog facts is UNKNOWN, never an attacker. Facts are fetched
     for every unknown card that could be featured before the final pick, and a
     spec that still depends on an unknown card is never cached.
   - `DERIVE_VERSION` is 3, and the spec cache key includes the deck name.
3. The energy tokens on the box render at 18px, so they use the same full glyphs
   (with cutouts) as card-detail pages. The simplified small glyphs are only for
   14px and below.
4. Darkness energy uses dark (black) ink on its teal disc everywhere, as printed.
5. Box faces have no strokes. A silhouette underlay closes the seams, and the edge
   highlights are clipped to the box outline. Nothing is drawn outside the box,
   and the corners meet at every pixel ratio.

**Why:** The owner's review found four faults:
- No art had ever reached production. The webp glob in the deployed chunk was empty.
- The boxes featured utility Pokemon: Dudunsparce on Hide 'n' Sneak (Dhelmise), and
  no Bastiodon on Gengar ex / Bastiodon.
- The box icons lacked the cutouts that card pages show.
- Strokes overhung the box edges and corners.

**Implications:**
- The art ships on the next deploy. No storage upload is needed, because the
  images are bundled assets.
- A future ignore-file change that drops the art now fails CI instead of shipping
  silently.
- Featured-card tests in `deckArt.test.ts` pin the rule with real card facts.
- Cached specs from DERIVE_VERSION 2 are re-derived once.
