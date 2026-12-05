---
date: "2026-12-05"
title: "Scanner reads the number strip off several frames of the card and believes only a key two frames agree on"
decided_by: "Chey (via Claude Opus 5.5)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner reads the number strip off several frames of the card and believes only a key two frames agree on
**Decided by:** Chey (via Claude Opus 5.5)

**Decision:** The scanner reads the bottom strip of up to four LATER frames of
the same presented card. When the capture crop's own OCR read found no number
pair, it fills one in (with its set code) only if at least two frames read the
same pair and no other pair has as many votes. When the capture read a pair of
its own, frames that agree on a DIFFERENT pair and outvote it may replace it,
but only if the card the new pair resolves to is the one the read name or the
picture already point at (owner ruling, same day, below).

- **Where the frames come from.** While the presentation episode (#419) is
  WATCHING the card just captured and the engine still locks that track, the
  page grabs a re-warped crop of the latest frame (`ScanEngine.capture`), at
  most one every 250 ms, inside 2.5 s of the shutter, at most four
  (`scan/ui/stripReread.ts`, `REREAD_DEFAULTS`). A different card, a broken
  episode or a lost lock ends the session. The grab is a warp and a JPEG
  encode, no OCR.
- **When they are read.** After the capture's own read returns, in the same
  OCR worker, strip band only (no name band, no corner or escalation rung), as
  the frames arrive. Reading stops the moment more frames could not change the
  answer (`stripVoteSettled`): a capture whose own pair two frames back stops
  there, and nothing runs past 7 s from the shutter. OCR stays off the capture
  path.
- **The vote** (`scan/ocr/stripVote.ts`, pure):
  1. The capture's own pair counts as ONE vote. It is replaced only when at
     least two frames agree on a different pair (rules 2, 2b) that outvotes it
     — the capture plus every frame that read the capture's pair — and only
     through the guard below. A tie with it, or no majority among the frames,
     leaves it as it is.
  2. A re-read pair counts only if at least `STRIP_AGREE_MIN` (2) frames read
     the same number and denominator, and it beats every other pair outright.
     A tie is no answer.
  2b. A re-read pair must look printed: the number zero-padded to the
     denominator's width (2+ digits) and not zero. Frames of one card share its
     blur and on the bench agreed on misreads like `03/159`, `00/1`; every
     right pair on the real-crop bench is three digits over three.
  3. The set code is taken only from frames on the agreed pair, by majority. A
     badge with no number never votes.
  4. Nothing else changes: name, `pass`, `ms` stay the capture's.
- **The override's guard** (`scan/ui/stripOverride.ts`, owner ruling
  2026-12-05: "only if the agreed pair is consistent with the identity evidence
  already in hand ... If the agreed pair points to a different card than the
  name/picture, do not override; the row asks as today"). The proposed read is
  resolved first and kept only when the ladder is sure of one card and, if the
  read name is long enough to say anything, it is that card's name (number-only
  words such as the HP are ignored); with no readable name, the card must be
  among the picture's candidates (phash top matches or the image vector's).
  Otherwise the capture's own read is resolved instead, exactly as before. Both
  happen before the identity is decided. The device and the bench call the same
  function.
- **It lands once.** The voted read is folded into the single read handed to
  the resolve leg, before the identity is decided. A row never lands as
  needs-you and then changes itself, so the 2026-09-07 ruling ("If it isn't
  totally resolved, it stays in the side") holds, and a row the user
  confirmed is never touched. `identityRecord` gains `stripVote`
  ({frames, votes, pairs, used, overrode?, rejected?}) for telemetry.

**Why:** The single capture crop finds a number pair on 29 of 116 real
full-resolution crops (#416). Re-reading that one frame harder bought as many
wrong numbers as right ones. A wrong read is a property of one frame's pixels;
two frames agreeing on the same wrong pair is much rarer than on the right one.

Measured (right / wrong number pairs and set codes on cards with printed
truth; AUTO-ID = identified without asking; WRONG = confident wrong identities).
"fill only" is the first cut (frames used only when the capture read no pair);
"+ override" adds the guarded override.

| bench | frames | pair right | pair wrong | code right | code wrong | AUTO-ID | WRONG | needs-you |
|---|---|---|---|---|---|---|---|---|
| real crops (276; pairs scored on 116 full-res) | none (before) | 29 | 5 | 19 | 3 | 232 | 0 | 44 |
| | jitter σ4 ×4, fill only | 32 | 5 | 20 | 3 | 233 | 0 | 43 |
| | jitter σ4 ×4, + override | 33 | 4 | 20 | 3 | 233 | 0 | 43 |
| | jitter σ8 ×4, fill only | 33 | 5 | 20 | 2 | 233 | 0 | 43 |
| | jitter σ8 ×4, + override | 34 | 4 | 20 | 2 | 233 | 0 | 43 |
| synth White Flare (104) | none (before) | 44 | 9 | 6 | 3 | 95 | 1 | 8 |
| | jitter σ4 ×4, fill only | 46 | 9 | 7 | 2 | 95 | 1 | 8 |
| | jitter σ4 ×4, + override | 46 | 9 | 7 | 2 | 95 | 1 | 8 |
| | 4 sibling renders, fill only | 78 | 9 | 15 | 0 | 101 | 1 | 2 |
| | 4 sibling renders, + override | 83 | 4 | 17 | 0 | 102 | 1 | 1 |
| video replay (175 captures, 21 videos) | none (before) | 8 | 5 | 3 | 14 | — | — | — |
| | real later frames, default plan | 10 | 5 | 4 | 14 | — | — | — |

Wrong reads and WRONG identities did not rise on any bench. The real-crop
datasets hold one frame per capture, so "jitter" re-warps the capture crop with
its corners moved (a pessimistic proxy: the frames share all the blur) and
"siblings" uses the other synthetic renders of the same card (an optimistic
proxy: fully independent draws).

- **Energy Retrieval (`WHT 082/086`).** On siblings it resolves without asking
  on three variants that asked before (fill), and the override adds 082:2,
  whose capture read `08/006`: three frames agreed on `082/086 WHT`, the read
  name is Energy Retrieval, and it now resolves to sv10.5w-082. sv01-171
  resolves on two more variants.
- **The overrides.** Siblings: 5 proposed, every one replacing a wrong capture
  pair, all 5 kept and all now right. Real crops σ4: 4 proposed; 2 kept
  (denominators fixed, `157/163` → `157/165`, `121/162` → `121/182`, both
  right), 2 rejected by the guard (one row still identified by its picture,
  one still asks). σ8: 2 kept; one is a low-resolution crop whose kept pair
  fixed the denominator but still reads 125 for 126, and the ladder still named
  the right card. Synth σ4: 1 kept (`001/006` → `081/006`, Cheren, right card).
  No override changed a confident identity to a wrong one.
- **Video.** The replay uses the real later frames the engine sees, but YouTube
  footage is 480–810 px across the card and often captioned over its bottom,
  so its strips mostly cannot be read. The default plan proposed no override;
  a 125 ms plan proposed one (wrong capture pair → right), counted before the
  guard because the replay does not run the resolve ladder.
- The one WRONG on synth (a phash match) predates this.

**Cost per presentation:** up to four extra warps + JPEG encodes on the main
thread while the card is watched (the same work as one capture each). Strip
reads: median 206 ms per frame in node on the video frames against 888 ms for a
capture read (about 23%), at most four, read as they arrive and stopped as soon
as more could not change the answer. With the override, a capture that read its
own pair now reads frames too, but stops after the first two that agree with
it (about 0.4 s of OCR, and the second frame arrives ~0.5 s after the shutter).
A proposed override costs one extra resolve round trip when the guard rejects
it. The resolve can wait at most until 7 s after the shutter, inside the 8 s
embed budget and the 12 s identity backstop.

**Implications:**
- The re-read helps only when the user holds the card long enough for later
  frames: on the video replay the default plan found 2+ frames for 66 of 175
  captures. A quick swap gets the capture read alone, as before.
- Owner ruling 2026-12-05 (this file's second commit): a strip vote may
  overrule the capture's own pair, guarded as above; a row whose override is
  inconsistent asks as it did before.
- Not decided here (owner): whether to shorten the gap (4 frames at 125 ms
  gained 5 pairs on video against 2, no new wrongs), and whether older sets
  that print unpadded numbers should get help from the re-read (rule 2b
  excludes them).
- Unverified: real-phone frame-to-frame independence and timing on an iPhone;
  the bench numbers are the floor and ceiling of what the phone will see.
- Benches: `scripts/scan-bench/bench.ts --strip-frames jitter:K:SIGMA|siblings:K`
  and `scripts/scan-bench/video/replay.ts --rereads N` +
  `scripts/scan-bench/video/strip_vote.ts`.
