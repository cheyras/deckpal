---
date: "2026-12-05"
title: "Scanner review: Add waits for every printing; the toast counts cards"
decided_by: "@cheyras (owner field session 2026-12-05; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner review: Add waits for every printing; the toast counts cards
**Decided by:** @cheyras, in the 2026-12-05 field session. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:**

1. **Add waits for every printing.** A named row whose card has more than one printing to choose from, with none chosen, blocks Add. The bar reads "Pick printings for N cards", where N counts rows. It looks disabled (`aria-disabled`) but stays tappable. A tap sends nothing: it scrolls to the first such row and pulses its printing select. With nothing left to pick, the bar reads "Add N cards" as before. The "N scans unresolved — commit without them?" question for unidentified rows is unchanged (2026-09-05 ruling) and comes after the picks.
   - The row no longer takes the primary printing on its own (`Scan.tsx loadVariants`), and neither does the commit path (`commit.ts planCommit`). A row takes a printing by itself only when exactly one is there to take. Otherwise it waits for the reader, or the voice.
   - A right swipe in swipe review does not accept a card whose printing is not picked. The card springs back and its select is brought forward.
2. **Which printings decide.** Only the **standard** tier counts (`FeedVariant.tier`), for example Normal and Reverse Holofoil. One standard printing plus stamped or special ones (Play! Pokémon and Prize Pack stamps) resolves to the standard one, with no pick. A card with no standard printing counts all of them. This is the planner's default for a question the owner has not answered. It is one constant: `printing.ts SPECIAL_PRINTINGS_FORCE_A_PICK` (false). Setting it to true makes every printing count.
3. **"Added N cards" counts cards.** The toast prints the sum of the copies written (`feed.ts commitCounts`, `CommitResult.cards`). That is the same sum the Add button showed. The API's `applied` counts lines after folding, one per printing, which is why "Add 10" used to become "Added 8". If the server applied fewer lines than were sent, the toast says "Added some of these — check your collection." and logs it, rather than print a number that may be wrong.
4. **Smaller fixes in the same pass:**
   - **O1:** re-entering the scan step replays no old status event (`statusLine.ts initialStatus(now, seen)`). A successful Add forgets the "Same card again" flag of the rows it sent.
   - **O5:** a row says "You picked this card" for the reader's pick. It says "Matched from the printed number" only when a printed-key rung named it (`FeedEntry.namedBy` / `resolvedBy`).
   - **O7:** when the count chip's named form does not fit, it reads "N repeated" and never cuts a word.

This **completes** the 2026-09-04 "no silent default" ruling for the scanner. It **amends** the first Implications line of `2026-12-05-scanner-review-leftovers-printing-pick-has-no-preselection-one-reachability-answ.md` ("A row still commits its primary printing if the reader never picks …"): it no longer does.

**Why:**
- The owner, 12-05, on the energies: the scanner should not "just pick one" when a card comes in more than one printing.
- Asked about the "Add 10" → "Added 8" toast (F09, F29), he wants the number he tapped to be the number he is told.
- The "Which printing?" placeholder from the leftovers branch was cosmetic while the commit still sent the primary behind it. Now it is true.

**Implications:**
- A batch of energies, each with Normal and Reverse, needs one pick per row before Add. That is the trade the ruling asks for. Voice picks count.
- `tests/browser/scanReviewList.mts` covers this at 390×844, 428×926 and 1280×800:
  - three rows read "Pick printings for 3 cards";
  - a tap sends no batch, shows the first row and pulses its select;
  - picking all three gives "Add 3 cards", then "Added 3 cards to your collection.";
  - one row of three copies gives "Add 3 cards" and "Added 3 cards";
  - every `variantId` sent is the one the reader chose.
- Unit tests:
  - `add-waits.test.ts`: tiers, the three `commitGate` outcomes, the O1 replay (reproduced without the fix, absent with it), and the chip's short form.
  - `commit-counts.test.ts`: 10 rows with three copies of one printing make 8 lines and 10 cards.
- The "pill is never 'same' after returning from Add" check is a unit replay of the status clock, not a browser run. The browser fixture has no camera step.
