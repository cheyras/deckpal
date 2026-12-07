---
date: "2026-12-05"
title: "Scanner review leftovers: printing pick has no preselection; one reachability answer per page"
decided_by: "Chey (via Claude Opus 5.5)"
areas: ["scanner", "frontend"]
supersedes: []
---
## 2026-12-05 — Scanner review leftovers: printing pick has no preselection; one reachability answer per page
**Decided by:** Chey (via Claude Opus 5.5)

**Decision:** Three leftovers from the 2026-11-27 White Flare scan session (SCAN-SPEC S5) were checked against current main.

1. **"Pick a printing" on every row.** The rule the owner asked for is already the code: `printingState` (`scan/ui/printing.ts`) resolves a card with one catalog printing straight to its chip, and `variantConfidence` (`@deckpal/matching`) requires a choice only above one legal variant. The prompt was on every row because every White Flare common and uncommon has three or four standard printings (Normal, Reverse Holo, Poké Ball and Master Ball reverses; measured over all 86 cards via `/api/cards/:id`). Only the five Double Rare ex have one standard printing. That rule is unchanged. What did change: the printing select in the list row (`FeedEntryCard`) and in swipe review no longer shows the primary printing as chosen before the reader chooses. It shows a disabled "Which printing?" placeholder. A `<select>` fires no change event for the option already showing, so a reader holding a Normal copy, the commonest printing, chose "Normal" and the row stayed orange. Every printing, the primary included, is now a real pick.
2. **The launcher over the last row's controls.** #417's `data-fab-bar` / `data-fab-clear` already fixed this. Re-measured with `tests/browser/scanReviewList.mts` at 428×926, 390×844 and now 1280×800: no overlap with the last row's controls, the Add or Verify button, or the bin's last row. No code change.
3. **`/api/me` 401s.** This is not a signed-out loop. The 401s are the offline banner's reachability probe, which is uncredentialed by design. #417 throttled the per-focus re-probe. One cause remained: the hook lives in AppShell's `PwaUi`, and AppShell remounts on public/private navigation, on chromeless pages, and on the identity key, and each mount probed again. On deckpal.app, signed out, /series → /auth → /series → /features → /pokedex → /auth → /search made 4 probes in 21 s. The probe's answer and its in-flight request now live at page scope (`createProbeState` in `lib/connectivity.ts`). A mount asks only when a focus would, and joins a probe already in flight. The same walk on this branch makes 1 probe, and React StrictMode's dev double-mount no longer makes 2.

**Why:** Owner ruling 2026-09-04: identity and printing carry separate confidences, and a multi-printing card needs the reader's pick, with no silent default. A select that shows the primary as already chosen is a silent default that also cannot be confirmed. The probe changes how often it runs, not what it does.

**Implications:**
- A row still commits its primary printing if the reader never picks (`commit.ts` fallback, unchanged). Blocking Add on an unpicked printing is the remaining step of the 2026-09-04 ruling and needs an owner decision.
- `useConnectivity` state is now per page, not per mount. `online`/`offline` events still always probe, and the offline back-off is unchanged.
