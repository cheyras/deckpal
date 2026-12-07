---
date: "2026-12-05"
title: "Scanner energies: a bare number counts when the picture agrees, a badge asks the picture, and a sure picture names the family"
decided_by: "@cheyras (owner rulings on the 2026-12-05 plan; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner energies: a bare number counts when the picture agrees, a badge asks the picture, and a sure picture names the family
**Decided by:** @cheyras, ruling on the 2026-12-05 plan (WI-5, WI-7, WI-8). Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:** the resolve ladder (`apps/api/src/scan/resolve.ts`) and the scan list treat a basic energy, and any card whose picture several printings share, in four ways.

1. **A bare number counts when the picture agrees.** A set code plus a number with no denominator (`MEE` + `004`) is honoured only for a set that prints no denominator (`printed-set-code.json` `denominator: null`: SVE, SVP, MEE, MEP). It is confident only when the image index agrees:
   - the vector's top-1 is the card itself or shares its picture; or
   - the top-1 is a basic energy of the same type, and no other card of that type in the set is one digit different (MEE 001 and 009 are both Grass, so a Grass picture does not confirm `001`); or
   - the top-1 is within the margin of the card.

   With no image index at all, a phash within the confident bar may vouch, but never for an energy. Otherwise the answer asks, with the read card first. SVI and every other denominator set never take this rung on a bare number.
2. **A badge with no number asks the picture.** `"badge+picture"`: when the picture is sure of one same-picture group (`fuse.ts groupVerdict`: its top-1 is decisive against everything outside the group), and exactly one member of that group is in the badge's set, the ladder names that member. If the picture is sure only of an energy TYPE, the answer is that type's family, with the badge's set first. If neither applies, `"badge-set"` lists the set's cards that the picture or the hash nominated, or the whole set when it has at most 30 cards. That list is unconfident and never auto-added. It is skipped when the picture is decisive on a card of another set, because the badge is then a misread.
3. **A sure picture names the family.** When the picture is sure of a family (one picture, or one basic-energy type) but not of its printing, the response carries `open: { kind, label }` alongside `printingOpen`. The row lands NAMED ("Lightning Energy · which printing?") in a terminal `open` state, for every same-picture family, not only energies. Its choices are ordered: the read set's printings, then the picture's, then the type's, then the newest. A `"name-family"` answer becomes open the same way when the vector's top-1 is among its printings and its whole list is one showable family. An unindexed namesake holds the family back.
4. **The client** (WI-8):
   - The picker shows no hash percentages.
   - "Not this card?" on an open row returns it to unidentified.
   - An open row counts as a printing to pick, not as an unidentified card.
   - "Same as last scan" compares open rows by family. It never fires on furniture words ("Energy", "Basic Energy"), or on two reads whose set codes and numbers differ.

**Why:** in the owner's 2026-12-05 session, nine basic energies scanned. Several landed as "needs you" with the right card buried in the list. Others carried the hash's 91 % on two printings of one picture, which he read as a confidence. The plan's ledger (F11–F13, F15–F22, F30, O2, O10) traces each case.

The rulings:
- a bare number is accepted with guards, and the picture-agreement check is the guard;
- a row is named at family level when the picture is sure of the family;
- percentages go;
- the repeat flag only fires on a specific card or family.

Precision over recall stays the rule: nothing here may add a WRONG confident answer.

**Implications:**
- Measured on `scripts/scan-bench` (`bench/` under `scan-reviews/2026-12-05/`). The gates were hard and all hold:

  | Set | Before | After |
  |---|---|---|
  | Real crops, no frames | AUTO-ID 232, WRONG 0, NEG-FALSE 0/11 | 232 / 0 / 0/11, NAMED-OPEN 28 (truth offered in all 28, in the first 3 in all), WRONG-TYPE 0 |
  | Real crops, `--strip-frames jitter:4:4` (gate ≥ 233 / 0) | 233 / 0 | 233 / 0, NEG-FALSE 0/11, NAMED-OPEN 27, WRONG-TYPE 0 |
  | Synthetic White Flare (bar: WRONG ≤ 1, the same row) | 95 / 1 (sv10.5w-033:7) | 95 / 1, the same row; 6 Energy Retrieval rows needs-you → open |
  | energy-synth (330 basic energies × 5, gate WRONG 0 / WRONG-TYPE 0) | 112 / 2, both of another type (sve-006 read `005`; mee-009 hash-named Therapeutic Energy) | 112 / **0**, WRONG-TYPE **0**; NAMED-OPEN 1242 (truth offered in all 1242, in the first 3 in 833); needs-you 1536 → 296 |

  energy-synth by era class (`by-era.ts`; X is placeholder art, so not a fair row):

  | Class | Rows | AUTO-ID before → after | WRONG | NAMED-OPEN after | needs-you before → after |
  |---|---|---|---|---|---|
  | A (code + bare number) | 200 | 27 → 27 | 2 → 0 | 159 | 171 → 14 |
  | B (number pair) | 1145 | 85 → 85 | 0 → 0 | 1018 | 1060 → 42 |
  | C (no number) | 65 | 0 → 0 | 0 → 0 | 65 | 65 → 0 |
  | X (placeholder art) | 240 | 0 → 0 | 0 → 0 | 0 | 240 → 240 |

- The energy-synth dataset, the era audit (`energy-eras.data.json`) and the per-class table are WI-5a/5c. See `scripts/scan-bench/README.md`.
- **Two more narrowings, both from energy-synth:**
  - **The hash may not name a card alone when a basic energy is among its next four matches** (`artFamilies.ts hashMayNameAlone`, the `/scan` route). A special energy is printed on the basic energies' template: the hash named Therapeutic Energy at distance 6 for a MEE Basic Grass Energy whose picture the vector was sure of. The resolve leg decides those now. Real crops and White Flare are unchanged by it.
  - **An open energy family is listed whole** (`resolve.ts familyList`), up to 50 printings (Fighting). Cards outside the family only fill up to the old 25. Cut at 25, the list left the truth out of 383 of 1241 named rows.
- The first attempt widened rung 2 to any set badge. It cost three real-crop AUTO-IDs (229): a misread badge plus a picture decisive on another set's card. Rung 2 now steps aside whenever the picture is decisive elsewhere. That narrowing is the plan's fallback ("require a second signal").
- energy-synth with `--strip-frames siblings:4`: AUTO-ID 178 → 178, WRONG 2 → 0, WRONG-TYPE 2 → 0, NAMED-OPEN 1179, needs-you 1470 → 293.
- **Not measured:** the field gates (18/18 non-energy field cards, ≥ 8/9 field energies). The 2026-12-05 field dataset needs the scan-flags endpoint, which answered 401, and this round does not sign in.
- The response gains `open`, `badge+picture` and `badge-set` (API.md). Older clients ignore `open` and see an unconfident, printing-open answer, as before.
- `catalogPort.bySet` caps a set listing at 31 rows: one past `SMALL_SET_MAX`, so a bigger set is recognised and not listed.
