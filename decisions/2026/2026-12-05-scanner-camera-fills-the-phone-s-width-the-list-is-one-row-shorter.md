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
