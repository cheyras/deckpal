---
date: "2026-12-05"
title: "Scanner: hold the hash claim until the resolve leg reports"
decided_by: "@cheyras (Option 1, keep it off: 12-05 scanner round plan; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner: hold the hash claim until the resolve leg reports
**Decided by:** @cheyras, through the 2026-12-05 scanner round plan: **Option 1, keep it off; the flag and the bench's hash-first line stay.** Drafted by Claude Opus 5.5 on behalf of @cheyras. The owner confirms it at the round's PR review. No code changes: the flag ships `false`.

**Decision:** keep `HOLD_HASH_CLAIM` off. As originally proposed: `HOLD_HASH_CLAIM` in `apps/web/src/scan/ui/identity.ts` chooses between two behaviours. It defaults to `false`, which is today's behaviour.

- **Off (today).** The tie-gated dHash names a card on its own (distance at most `PHASH_SOLO_MAX` = 7, and `TIE_MARGIN` clear). The capture then settles at once and lands in the review list under the hash's name. If the resolve leg (vector + OCR + `/scan/resolve`) later confidently names a different card, `Scan.tsx`'s late correction (`narrowedIdentity` → `feed.resolveRow`) swaps the row.
- **On.** The hash's claim is held (`IdentityState.heldClaim`). The capture stays `pending` on the camera, and the pill reads "Scanned ✓ identifying…", until the resolve leg reports. It then settles once, with the name today's late correction would have left on the row:
  - the ladder's confident answer when that answer is a different card;
  - otherwise the hash's card, with its identity and meter.

  The final card is the same in both settings; only the time a name first appears changes. The one exception is the 12 s fuse (`IDENTITY_BACKSTOP_MS`). If the resolve leg never reports, a held claim settles `needs-you`, with the hash's card first in the picker, rather than an unconfirmed name. With the flag on, the identity record gains `hashClaim`: the card the hash said, whatever the capture became.

**Why this is a call, with the numbers:**

*Where a wrong hash name shows today.* The pill does not show it: since #419 it waits for the final name. The tray thumbnail does not show it either: a tick, no name. The **review-list row** does. It shows the hash card's name, set and number, catalogue art and "Match N% · dist D", and it starts loading that card's printings. This lasts from landing until the resolve answer arrives:
- landing = the hash's answer + `DURATION.confirmTick` (240 ms) + the 420-720 ms courier;
- an estimated ~2-2.5 s at p50 and ~4 s at p90 on the field timings below.

The swap does not happen at all, and the wrong name stays, when the reader has already ticked the row as verified, changed its quantity, or has its picker open (`narrowedIdentity`'s guards and `pickerRowRef`). The hold covers those cases too.

*How often (bench, `scripts/scan-bench/bench.ts`, new "hash-first" line):*

| set | hash-named alone | hash wrong | resolve leg confirmed / silent / overruled |
|---|---|---|---|
| real crops (276 cards, 7 datasets incl. field 11-25/26) | 8 (2.9 %) | 0 | 7 / 1 / **0** |
| synthetic White Flare captures (104) | 14 | 1 (Joltik → Raticate, 5 bits) | 13 / 0 / **1** |

With the hold on, the synthetic run goes from WRONG 1/96 to **0/96** and from AUTO-ID 95 to **96**. The real-crop numbers are unchanged (232/276, WRONG 0). The owner's 2026-11-27 field captures, 37 settled identity records, include **0** hash-named captures, because real camera crops sit 10-13 bits from the right card and the hash names alone only at 7 or less. The October telemetry (09-07..09-27) has 10 of about 135. The owner's Lillipup → Herdier row read "dist 12", so the ladder, not the hash, named it (#416). **The hold would not have changed that row.**

*What it costs (owner telemetry, `msToResolve` of identity records):*
- The resolve leg reports at p50 **3.7 s** and p90 **5.3 s** after the shutter (Nov 2026, n=31, none backstopped); the October numbers are 4.1 s and 7.1 s (n=106).
- The hash's claim lands at p50 **1.1 s** (n=10, Oct; 0.4-4.2 s).
- So on a hash-named capture the hold adds roughly **2.6 s at p50 and ~4-5 s at p90** before the thumbnail leaves the camera.
- No other capture waits longer: anything the hash does not name already waits for the resolve leg.

**Options for the owner:**
1. Keep it off (today). The first name is ~2.6 s faster on the ~3 % of real captures the hash names alone. A wrong first name was measured 0 times in 276 real crops and once in 104 synthetic blurred and glared ones, and it is corrected in place within seconds unless the row was already touched.
2. Turn it on. No hash name is ever shown before the resolve leg has had its say, which is the "precision over recall" ruling applied to timing. The cost is ~2.6 s (p50) more on the camera for that ~3 %. A capture that would otherwise show a name unchecked shows "identifying…" and, at the 12 s fuse, asks.

**Implications:** Flipping it is one constant. Nothing else in `Scan.tsx` changes, because the late correction becomes a no-op when the row lands already corrected. `bench.ts --hold on` scores the on setting. If it is turned on, watch `hashClaim` against `cardId` in the identity records: a mismatch is a wrong name the hold kept off screen.
