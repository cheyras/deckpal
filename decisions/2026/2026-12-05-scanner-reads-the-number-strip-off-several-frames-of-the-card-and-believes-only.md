---
date: "2026-12-05"
title: "Scanner reads the number strip off several frames of the card and believes only a key two frames agree on"
decided_by: "Chey (via Claude Opus 5.5)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner reads the number strip off several frames of the card and believes only a key two frames agree on
**Decided by:** Chey (via Claude Opus 5.5)

**Decision:** When the capture crop's own OCR read finds no number pair, the
scanner reads the bottom strip of up to four LATER frames of the same presented
card and fills in the number pair (and set code) only if at least two of them
read the same pair and no other pair has as many votes.

- **Where the frames come from.** While the presentation episode (#419) is
  WATCHING the card just captured and the engine still locks that track, the
  page grabs a re-warped crop of the latest frame (`ScanEngine.capture`), at
  most one every 250 ms, inside 2.5 s of the shutter, at most four
  (`scan/ui/stripReread.ts`, `REREAD_DEFAULTS`). A different card, a broken
  episode or a lost lock ends the session. The grab is a warp and a JPEG
  encode, no OCR.
- **When they are read.** Only after the capture's own read returns with no
  number pair, and in the same OCR worker, strip band only (no name band, no
  corner or escalation rung). The read stops as soon as the vote is settled
  (`voteSettled`) and never runs past 7 s from the shutter. OCR stays off the
  capture path.
- **The vote** (`scan/ocr/stripVote.ts`, pure):
  1. The capture's own read is never weakened. A pair it read is used as it
     is today; the re-reads are not even read.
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
- **It lands once.** The voted read is folded into the single read handed to
  the resolve leg, before the identity is decided. A row never lands as
  needs-you and then changes itself, so the 2026-09-07 ruling ("If it isn't
  totally resolved, it stays in the side") holds, and a row the user
  confirmed is never touched. `identityRecord` gains `stripVote`
  ({frames, votes, pairs, used}) for telemetry.

**Why:** The single capture crop finds a number pair on 29 of 116 real
full-resolution crops (#416). Re-reading that one frame harder bought as many
wrong numbers as right ones. A wrong read is a property of one frame's pixels;
two frames agreeing on the same wrong pair is much rarer than on the right one.

Measured (right / wrong reads; WRONG = confident wrong identities):

| bench | frames | pair right | pair wrong | code right | code wrong | AUTO-ID | WRONG | needs-you |
|---|---|---|---|---|---|---|---|---|
| real crops (276; OCR on 116 full-res) | none (before) | 29 | 5 | 19 | 3 | 232 | 0 | 44 |
| | jitter σ4 ×4 | 32 | 5 | 20 | 3 | 233 | 0 | 43 |
| | jitter σ8 ×4 | 33 | 5 | 20 | 2 | 233 | 0 | 43 |
| synth White Flare (104) | none (before) | 44 | 9 | 6 | 3 | 95 | 1 | 8 |
| | jitter σ4 ×4 | 46 | 9 | 7 | 2 | 95 | 1 | 8 |
| | 4 sibling renders | 78 | 9 | 15 | 0 | 101 | 1 | 2 |
| video replay (175 captures, 21 videos) | none (before) | 8 | 5 | 3 | 14 | — | — | — |
| | real later frames, default plan | 10 | 5 | 4 | 14 | — | — | — |

Wrong reads did not rise on any bench. The real-crop datasets hold one frame
per capture, so "jitter" re-warps the capture crop with its corners moved
(a pessimistic proxy: the frames share all the blur) and "siblings" uses the
other synthetic renders of the same card (an optimistic proxy: fully
independent draws). On siblings, Energy Retrieval (`WHT 082/086`) resolves
without asking on three variants that asked before, and sv01-171 on two. The
video replay uses the real later frames the engine sees, but YouTube footage is
480–810 px across the card and often captioned over its bottom, so its strips
mostly cannot be read. The one WRONG on synth (a phash match) predates this.

**Cost per presentation:** up to four extra warps + JPEG encodes on the main
thread while the card is watched (the same work as one capture each). Strip
reads only when the capture read found no pair: median 206 ms per frame in node
on the video frames against 888 ms for a capture read (about 23%), at most four,
stopping as soon as the vote settles. The resolve can wait at most until 7 s
after the shutter, inside the 8 s embed budget and the 12 s identity backstop.

**Implications:**
- The re-read helps only when the user holds the card long enough for later
  frames: on the video replay the default plan found 2+ frames for 66 of 175
  captures. A quick swap gets the capture read alone, as before.
- Not decided here (owner): whether a vote that disagrees with the capture's
  own pair should veto it (synth row 082:2 keeps its wrong single pair and
  asks), whether to shorten the gap (4 frames at 125 ms gained 5 pairs on video
  against 2, no new wrongs), and whether older sets that print unpadded numbers
  should get help from the re-read (rule 2b excludes them).
- Unverified: real-phone frame-to-frame independence and timing on an iPhone;
  the bench numbers are the floor and ceiling of what the phone will see.
- Benches: `scripts/scan-bench/bench.ts --strip-frames jitter:K:SIGMA|siblings:K`
  and `scripts/scan-bench/video/replay.ts --rereads N` +
  `scripts/scan-bench/video/strip_vote.ts`.
