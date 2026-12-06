---
date: "2026-12-05"
title: "Scanner camera fills the phone's width; the list is one row shorter"
decided_by: "@cheyras (owner field session 2026-12-05; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-05 — Scanner camera fills the phone's width; the list is one row shorter
**Decided by:** @cheyras, in the 2026-12-05 field session. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:** on a portrait phone, the scan step's camera square is as wide as the screen. There are no bars beside it, and the square is not cropped. The review list below gets the rest of the height, down to a floor of its header plus one whole row (`SCAN_LIST_FLOOR_PX` = 160). That floor keeps the newest scan visible when it lands.

- **One function sizes it.** `coords.ts cameraSlotHeight(colW, colH)` returns `min(colW, colH − SCAN_TOOLBAR_PX − SCAN_LIST_FLOOR_PX)` in portrait. Off portrait it returns `null`, and landscape and desktop keep the old `flex-[3]`/`flex-[2]` split with the `min(w, h)` square. **Capping the camera** ("at most N px", "at most X % of the screen") **is a change to this function only.**
- `Scan.tsx` measures the stage with a `ResizeObserver` and gives the camera wrapper a fixed height: the slot plus the 44 px capture bar. The list becomes `flex: 1 1 0` with the floor as its `min-height`. `CameraStage.tsx` and its `squareSide` are unchanged. The box is still the square of the slot it is given, so the 2026-09-04 "actually square" fix stands. The engine, the reticle and the canonical frame are untouched.
- **Recovering height on a short phone.** The 46 px "Scan" title row folds away on the scan step only when the square would otherwise fall short of the screen's width. Its help button then moves into the capture bar. Of the five sizes measured, only 390×664 needs this. The plan listed "Capture and Voice as overlay buttons on the camera" as the first recovery. It was not needed: the fold alone reaches full width at every measured size, and overlay buttons would compete with the reticle and the status pill.

**Why:** the owner, 12-05, on the black bars beside the camera: he wanted the square viewport "scaled up … to fill the sides", and he accepted a shorter list. His phone in Safari is 428×781. The old slot there was 428×309, a 309 px square with 59 px bars on each side.

**Implications:**
- Measured on the real route (`tests/browser/scanLayout.mts`, fake camera, no account):

  | Size | Square | Side bars | List height | Title row |
  |---|---|---|---|---|
  | 390×844 | 390 | 0 / 0 | 300 | shown |
  | 428×926 | 428 | 0 / 0 | 344 | shown |
  | 428×781 | 428 | 0 / 0 | 199 | shown |
  | 390×664 | 390 | 0 / 0 | 166 | folded |
  | 1280×800 | 361 (unchanged) | n/a | 271 | shown |

- The list on the owner's phone goes from about 238 px to 199 px, which is its header plus about one and a half rows. Reviewing a long batch means more scrolling, or the Verify step.
- O6: the longest status lines ("9 scans need you — they're in the list below", "Same card again · kept as a copy") fit the pill at 390 px, so the copy is unchanged.
- The suite mounts the real `Scan` route under a memory router (`scanLayoutFixture.tsx`) because the live `/scan` needs a sign-in. It measures layout only: the engine's model assets do not load there.

## Follow-up, same day: two whole rows always, and crop before bars
**Decided by:** @cheyras, on the first build's screens: the camera stays full width, but the list ALWAYS keeps at least two whole rows. At 428×781 the 199 px list showed about one. He preferred a top/bottom crop of the camera to side bars, as long as the reticle stays usable. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**This supersedes the floor and the "not cropped" lines above:**
- **The floor is two rows.** `SCAN_LIST_FLOOR_PX` = header 52 + 2 × row 148 + gap 10 = **358**. The 148 is a row with its printing control ("pick a printing"), measured at 390 and 428 wide (`scanReviewList.mts` `rowHeights`). An open row is 111 and a row whose printing is known is shorter still, so 148 is the tall case. The 52 is the sticky header (48) plus the rows' top padding (4).
- **Crop before bars, never into the reticle** (`coords.ts cameraBox`). When the floor leaves the slot shorter than the column is wide, the box stays full width. `object-fit: cover` then crops the picture top and bottom, into the canonical square's empty bands above and below the reticle (`RETICLE_MARGIN_FRAC` 0.06 each). Once the whole reticle (88 % of the square, plus 4 px clear) would no longer fit, the box narrows to the widest that still shows all of it. The side bars come back there, narrower than a square's would be. The engine, the canonical frame and the overlay mapping (`canonicalSquareMap`, valid for any box) are unchanged. Desktop and landscape keep the square.
- **The status pill hangs from the slot,** not the box, so a narrowed box does not clip it: the pill keeps the column's width.

| Size | Camera box | Side bars | List height | Why |
|---|---|---|---|---|
| 390×844 | 390×378 | 0 / 0 | 358 | full width, cropped 6 px top and bottom |
| 428×926 | 428×428 | 0 / 0 | 390 | the square fits under two rows |
| 428×781 (owner's Safari) | 348×315 | 40 / 40 | 358 | full width would crop into the reticle |
| 390×664 | 215×198 | 88 / 88 | 358 | as above, and it is a short screen |
| 1280×800 | 361 square (unchanged) | n/a | 271 | desktop |

**Implications:**
- On the owner's phone the list goes from 199 px (about one row) to 358 px (two whole rows). The camera goes from 428 to 348 wide: the bars he disliked come back at 40 px each side, against 59 before WI-3.
- **390×664 is the hard case.** Two whole rows leave a 198 px camera, and the reticle-safe width there is 215. A card in the reticle is then about 135 px wide on screen. That is still usable, but it is small. If the owner would rather see one-and-a-half rows on that size, the floor constant is the only change.
- To recover more width, the next steps are: crop into the reticle's own margin (the reticle would sit on the box edge), or move the capture bar onto the picture. Both are owner calls, and neither was taken.
- `tests/browser/scanLayout.mts` now asserts, at each phone size:
  - two rows: list ≥ `SCAN_LIST_FLOOR_PX`;
  - the whole reticle on screen;
  - a box no narrower than the reticle allows;
  - no bars at 390×844 and 428×926;
  - no status line clipped.

  Screens are in `scan-reviews/2026-12-05/screens-wi3b/`.
