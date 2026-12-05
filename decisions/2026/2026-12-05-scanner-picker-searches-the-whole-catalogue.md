---
date: "2026-12-05"
title: "Scanner picker searches the whole catalogue"
decided_by: "@cheyras (owner field session 2026-12-05, O4; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner picker searches the whole catalogue
**Decided by:** @cheyras, in the 2026-12-05 field session (ledger O4, the way out for F17–F19). Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:**

1. **A search box in the row picker.** On the Verify list, the "Which card is this?" picker (`AlternatesPopover`, `searchable`) has a "Search cards" box under its title. The OCR read stays as a chip under the box. The chip is no longer drawn with a search icon, because it is not an input. Typing two or more characters asks the same public catalogue search the header uses (`GET /api/search`, `q`, 20 results, newest set first). It asks after a 250 ms pause and aborts the previous request, so a slow answer to an abandoned query never renders.
2. **Results replace the suggestions while there is a query.** Cards from the set the read pointed at come first; otherwise the catalogue's order is kept. A result shows no percentage, because the catalogue did not look at the capture. Clearing the box brings the suggestions back. A failed search says "Search is unavailable" and leaves the suggestions in place.
3. **A result is picked exactly as a suggestion is.** `toSearchCandidate` (`pickerSearch.ts`) gives it the picker's shape (`from: 'search'`, no distance or confidence), and `toPickedMatch` turns it into a reader's pick. Scan.tsx `correctEntry` then names the row (`feed.resolveRow`) and loads its printings, so the row asks "Which printing?" like any other pick, and Add waits for that pick.
4. **The keyboard.** On focus, the list scrolls the row to just under its sticky header. If the box would still sit below what is visible (the list's bottom edge above the Add bar, or the visual viewport when the keyboard shrinks the page), the list scrolls on until it does not. This runs again when the visual viewport resizes, as the keyboard arrives. The picker keeps its height at focus as a minimum, so a shorter "Searching…" state cannot let the list scroll back under the keyboard. The input is 16 px so iOS does not zoom.
5. **Ranking and percentages of the suggestions are unchanged** by this change. The suggestion markup is untouched; the WI-8 branch owns them.

**Why:**
- On 12-05 the Grass, Water and Fighting energies (MEE 001, 003, 006) landed in "Needs your input" with the right card absent from the picker (F17–F19), and the only way out was "Discard and retake". The owner asked for search (O4).

**Implications:**
- `tests/browser/scanPickerSearch.mts` (suite `scan-picker-search-proof`) checks this at 390×844, 428×926 and 428×781 with touch, and at 1280×800. iOS cannot be run on this Windows machine (`tools/ios-sim` is macOS-only), so the keyboard is modelled two ways: as an overlay (box above a 336/346 px keyboard: at 428×781 its bottom is at 384 against a keyboard top of 435) and as a shrunk page (viewport 346 px shorter: box at 306–340, Add bar at 381). In the shrunk 435 px page there is room for the box but not for the results under it, so they need a scroll. A real-device check on the owner's phone is still owed.
- When WI-8's read-set ordering (`orderCandidates`) lands, `readSetFirst` here should use it, so suggestions and results agree.
- Prefilling the box (for example with the row's label) is not done. Open rows belong to WI-8.
