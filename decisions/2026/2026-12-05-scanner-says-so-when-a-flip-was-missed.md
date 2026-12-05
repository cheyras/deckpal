---
date: "2026-12-05"
title: "Scanner says so when a flip was missed"
decided_by: "@cheyras (2026-12-05 review plan WI-10; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner says so when a flip was missed
**Decided by:** @cheyras, through the 2026-12-05 review plan (WI-10, ledger F25 and F14). Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:**

1. **A record of every missed card.** `apps/web/src/scan/ui/missedFlip.ts` watches the auto-capture verdict each tick (Scan.tsx feeds it; it changes nothing the policy does). A run of at least 3 *uncovered* lock ticks (about 375 ms at 8 Hz) that ends with the card gone for 3 ticks, with no capture during it, is an **episode miss**. Uncovered means the presentation machine is IDLE or BROKEN, the states in which a lock is a card the policy should take. A card back is not a card. The record says which gate held each tick (`size`, `focus`, `busy`, or `unsteady` when the machine had nothing to offer), how long the run lasted, and how long after the last capture it started. It goes out as an `episode-miss` event inside the existing image-less `tick-trace` record (`flags.ts recordTraceEvent`). There is no server change.
2. **The card just taken leaving is not a miss.** After a break, the card just taken usually stays locked for a few ticks while the hand lifts it away. A lock within `QUIET_MAX` of the last capture's look counts as that card leaving, whatever its track. So does an unsteady lock on the capture's own track. These ticks are counted separately (`departTicks`).
3. **The reader is told only while flipping, and only for a real hold.** The status line shows **"Missed one — hold it a moment"** (its `notice`: priority 1, 2 s dwell) when two things hold. The run was at least `MISS_NOTICE_MIN_LOCK_TICKS` = 5 ticks (about 625 ms). And there was a capture in the 3 s before the miss, or a new card locks within 1.5 s after it, in which case the notice shows on that lock. A single card set down out of the size gate's reach and picked up again is recorded and says nothing.
4. **The notice keeps its 2 s against the next card's capture.** In `statusLine.ts`, a new capture used to preempt any lower-priority line at once. It no longer preempts an active notice. "Captured" shows after the notice's dwell if it is still current. Without this, the next card, usually taken within half a second, wiped "Missed one" before it could be read.

**Why:**
- F25: Nidorina was never captured during the fast-scan test (F14), with no row, no needs-input entry and no trace. The owner could not tell whether it was his mistake. WI-0 (reading the production tick traces) was skipped by the owner, so this ships the record that would answer that next time, plus the one line that tells him while it happens.
- Measured on the offline video replay (`scripts/scan-bench/video`, run `runs/wi10-miss2`: the 7-video set plus the stack-flip set, 10 videos, 1049 s of labelled card appearances, 117 appearances that locked and were never captured):

  | notice bar | notices | over a missed card | false | false per 60 s of cards |
  |---|---|---|---|---|
  | 3 ticks | 52 | 39 | 13 | 0.74 |
  | **5 ticks (shipped)** | **32** | **30** | **2** | **0.11** |

  Records are the same at both bars: 60, of which 45 fall on a missed card. Of the 13 false notices at 3 ticks, 11 were short size-held runs inside a card that was taken: the card just captured, lifted and re-identified. The 5-tick bar removes those. The 2 that remain are both on RLULfTjTFSs: one inside a taken card's stretch, one before the first labelled card. On the 12-card flip, held-card and set-down unit tests (`__tests__/missedFlip.test.ts`) the notice never fires.
- Captures are unchanged: on the 7-video set, captured 66/192 (34%) with 1 confident-wrong (a transition), the same as before. On the flip set (`flip_swaps.py`), swaps taken within 2 s are 99/177 (56%), and 84/122 (69%) of those not held for size, also the same as before.

**Implications:**
- **Coverage is 49%, not the plan's 80%.** 57 of the 117 uncaptured locked appearances get a record (35% on the 7-video set, 54% on the flip set). Of the 60 without one: 31 had fewer than 3 uncovered ticks (a glimpse the reader would not have seen either), 26 were judged to be the last card leaving (a new card that looks like the last one, such as two energies of one type), and 3 never left WATCHING (the machine never saw a break, which no tick-level signal can tell from the card staying). All gates in the footage were the size gate, because the videos cannot bring a card closer. The field record will show the device's mix.
- The thresholds can be swept offline without replaying video: `missed_resim.ts --tuning`, scored by `missed_flips.py` (README in `scripts/scan-bench/video`).
- The episode-miss record is the evidence that F27 lacked. Reading it still needs the owner-gated `/api/dev/scan-flags`.
