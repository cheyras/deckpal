---
date: "2026-12-06"
title: "Deck boxes feature a support Pokémon as a third card"
decided_by: "Chey (via Claude Opus 5.5)"
areas: ["frontend", "decks"]
supersedes: ["2026-12-06 deck boxes ship their art: engines are never featured while an attacker exists"]
---
## 2026-12-06 — Deck boxes feature a support Pokémon as a third card
**Decided by:** Chey (via Claude Opus 5.5). Owner request: the deck box "should show primary attacker and secondary attacker as well as primary support (or whatever the term for that would be.) up to 3 cards shown", prompted by "Mega Charizard X / Oricorio" showing only its attackers.

**Decision:**
- **Up to three featured cards**, in this order: the main attacker, a second attacker (only if it passes the existing `SECOND_CARD_RATIO` co-star rule, or the deck's name names it), and the deck's **support** Pokémon. Each `FeaturedCard` carries `role: 'attacker' | 'support'`.
- **This reverses "engines are never featured while an attacker exists"** (same-day entry *Deck boxes ship their art, feature attackers…*). An engine (`isEngine`: an activated Ability and a flat attack under 150) still never takes an attacker's slot; it is now the candidate for the support slot.
- **Picking the support:** an engine the deck's name names comes first ("Mega Charizard X / Oricorio", "Mega Sharpedo ex / Munkidori"), whatever its copy count — the player naming it says it matters. Otherwise the best-scoring engine the deck runs at least `SUPPORT_MIN_COPIES` (2) of, so a one-copy Fezandipiti ex or Squawkabilly ex is a tech and does not show. Never a pre-evolution, never another print of a featured attacker (no Dudunsparce beside Dudunsparce ex). A deck with no attacker keeps the old fallback and gets no support.
- **"As often as you like during your turn" counts as an activated Ability.** That is what makes Oricorio ex (Excited Turbo, 110 flat) an engine, so it is shown as the support rather than competing for the co-star slot. Gardevoir ex's Psychic Embrace reads the same way but its 190 attack keeps it an attacker.
- **Colours and style stay the attackers' business:** `deriveTypes` and `deckStyle` see only the attacker picks, so adding a support never recolours a box or changes its studio.
- **The three-card layout:** the existing two-card fan a step smaller, with the support furthest back (higher on the floor), smallest and turned furthest (-17°), so its art and name fan out above and beside the co-star. The front card's right edge is unchanged, so the title zone (`CLEAR`) is unchanged. Two cards (attacker + co-star, or attacker + support) and the pending placeholders keep the old layout. Reduced motion: unchanged (no motion under `prefers-reduced-motion`; the third card's rise is staggered 120 ms otherwise).
- `DERIVE_VERSION` 3 → 4, so every cached spec re-derives.

**Why:** A deck's identity is often its engine as much as its attacker — the owner names decks that way ("/ Oricorio", "/ Munkidori") and expects to see the card. The original reason for excluding engines was that they crowded out attackers in a two-card box; a dedicated third slot keeps the attackers first and still shows the support. The copy threshold keeps one-of techs off the box.

**Implications:**
- Golden run over the gauntlet lists and the fixture decks (real catalog facts): 10 of 15 decks gain a support (Munkidori, Lunatone, Dudunsparce, Silvally; Toxtricity when "Mega Sharpedo ex / Munkidori" is unnamed). "Mega Charizard X / Oricorio" keeps the same two cards with Oricorio ex now as the support (unnamed, it gains Oricorio). No deck loses or reorders an attacker, and no deck's energy types or style changed. Four decks add one card lookup (support candidates outside the first six are looked up before the pick is final — `factsStillNeeded` now covers the support slot).
- The decks index's accessible summary ("featuring A, B and C") lists the support too.
- Web critical path: 227.9 kB of the 230 kB budget.
