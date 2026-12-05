---
date: "2026-12-05"
title: "Scanner: a new scan always brings the review list to its top"
decided_by: "@cheyras (owner field session 2026-12-05; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner: a new scan always brings the review list to its top
**Decided by:** @cheyras, in the 2026-12-05 field session. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:** when a scan lands in the review list, the list goes to its top so the reader sees it land, wherever they had scrolled. There is one exception: a finger held on the list. Then nothing moves under it, "N new ↑" shows, and the list goes to the top as soon as the finger lifts, with no extra wait.

This **amends** the list-scroll part of `2026-11-27-a-flip-is-always-captured-the-same-card-after-a-break-is-a-flagged-row-with-undo.md`, DESIGN §4.5: "do not scroll for them", the 160 px follow zone, and "1 new ↑" for a scrolled-down reader. The rest of that decision stands.

- `handoff.ts listScrolledAway` is now "is a finger on the list" (`data-touch`). The `scrollTop ≥ 160` rule and the one-second quiet period after a user scroll are gone. A wheel, or a flick that has already ended, holds nothing and never defers.
- The scroll is ours (`handoff.ts scrollListToTop`): duration `clamp(160, distance / 6, 300)` ms on the enter curve, instant under reduced motion. It stops if a finger lands. It runs through `scrollOurselves`, so it is never mistaken for the reader's own scroll.
- The courier homes on the row while the list moves. The flight has a per-frame step cap (`COURIER_MAX_STEP_PX` = 40, with up to `COURIER_CATCHUP_MS` = 240 extra to arrive). This also fixes the `scanReviewMotion` "h-4: courier jumped ~51 px in one frame" failure that main carried. The 48 px bar was not raised.

**Why:** the owner, 12-05: "when it scans, I'm noticing if we're scrolled down on the page, it's not scrolling up to show it land … which I would rather have it do that." He scanned a Slowking while a Ciphermaniac's row was in view and never saw the Slowking land.

The held-finger exception keeps the 11-27 fix ("I won't be able to start scrolling"): a list that jumps against a thumb is worse than one that waits a moment.

**Implications:**
- A reader reviewing far down mid-scan loses their place on each landing. That is the trade he asked for, and the Verify step is a separate screen that is unaffected.
- `tests/browser/scanReviewMotion.mts` 4d now asserts the list is at its top within 400 ms of the row landing, with no pill. The new 4d2 asserts the held-finger case. Five consecutive runs pass at 390×844 and 428×926, with the max courier step at 40 px.
- If "always" should mean always, even under a finger, drop the `landedAbove && away` branch in `VerifyFeed.tsx`: a three-line change.
