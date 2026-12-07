---
date: "2026-12-06"
title: "Scan screen starts under the whole header and keeps the Verify bar's room"
decided_by: "@cheyras (owner report 2026-12-06; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: []
---
## 2026-12-06 — Scan screen starts under the whole header and keeps the Verify bar's room
**Decided by:** @cheyras. On his iPhone 13 Pro Max he reported that the top of the scanner's camera pane was "getting put behind the top bar of the app", with the reticle's top cut off, and that "Verify (17)" was cut off at the bottom of the screen. His standing ruling is that the reticle is always wholly on screen. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:**
- **The scan screen starts under the whole app header.** `Scan.tsx` positions its fixed screen at `calc(var(--app-header-h) + env(safe-area-inset-top) + 1px)`. That is the header's safe-area padding, its bar and its 1 px border, as `AppShell.tsx` draws it.
- **The camera is sized without the Verify bar, whether the bar is showing or not.** The PR #440 hotfix takes the column's `[data-fab-bar]` height off before `cameraSlotHeight`. While the list is empty, `PrimaryActionBar reserve` now leaves an invisible copy of the bar out of flow at the column's bottom. It has the same classes, so it has the same safe-area and Deck-E padding. The camera is then the same size before the first scan as after it. Without this, it shrank under the reader's aim when "Verify (1)" appeared: from 348×315 to 256×234 at 428×781.

**Why (root cause):** the reticle was never cropped by the camera box. The 12-05 box math (`cameraBox`, `canonicalSquareMap`) is right for every stream shape. The suite now checks it against a real portrait 1080×1920 and a real landscape 1920×1080 fake stream. Two separate offsets were wrong:
1. **Top.** `Scan.tsx` used `top: var(--app-header-h)`, which is 64 px. AppShell's header is `env(safe-area-inset-top)` plus 64 plus a 1 px border. In the Home Screen app and in Safari 26's edge-to-edge page, the inset is the status bar, 47 px on his phone. So the whole scan screen started 47 px up, under the header. The owner's screenshot (`deckpal-data/tack-reviews/2026-12-06/reticle/owner-iphone-2026-12-06.png`, 428×926 @3x) shows this. The header ends at 112. The reticle's bottom is at 465, which puts a 428 px canonical square at 63 to 491. So the box was a full-width 428 square starting at 64, and its top 48 px, about 23 px of the reticle's top, were behind the header. The suite's header stand-in was also only `--app-header-h` tall. It agreed with the bug, so the bug could not show.
2. **Bottom.** The 12-05 slot gave the camera, the capture bar and the two-row list floor the whole column. It never counted the Verify bar, which only appears once there is a row. With rows, the column overflowed by the bar's 81 px (99 px with a home indicator), and `overflow: hidden` pushed Verify below the screen. PR #440 fixed that by subtracting the bar once it shows. The suite never had a row in the list, so it never had a bar.

**Implications:**
- Measured with `tests/browser/scanLayout.mts`: three rows in the list, Deck-E's launcher on, and both stream shapes. The results are identical for portrait and landscape.

  | Size (visible) | Camera box | Side bars | Box top / header bottom | Reticle (y) | List | Verify bar |
  |---|---|---|---|---|---|---|
  | 428×781 (owner's Safari) | 255×233 | 87 / 87 | 65 / 65 | 79–284 | 358 | 700–781 |
  | 428×833 | 314×285 | 57 / 57 | 65 / 65 | 82–333 | 358 | 752–833 |
  | 428×845 | 328×297 | 50 / 50 | 65 / 65 | 83–344 | 358 | 764–845 |
  | 428×926 | 420×378 | 4 / 4 | 65 / 65 | 88–420 | 358 | 845–926 |
  | 428×926 + 47/34 insets (Home Screen app) | 346×313 | 41 / 41 | 112 / 112 | 131–406 | 358 | 827–926 |
  | 390×664 | 122×116 | 134 / 134 | 65 / 65 | 72–174 | 358 | 583–664 |
  | 390×700 | 163×152 | 114 / 114 | 65 / 65 | 74–208 | 358 | 619–700 |
  | 390×844 | 327×296 | 32 / 32 | 65 / 65 | 83–343 | 358 | 763–844 |
  | 390×844 + 47/34 insets | 253×231 | 69 / 69 | 112 / 112 | 126–329 | 358 | 745–844 |

- **The camera is smaller than the 12-05 table promised.** That table was measured with an empty list, under a header 47 px too short. At every size the camera now pays for the Verify bar (81 px, or 99 px with a home indicator). In the Home Screen app it also pays for the status bar. None of the camera's height is now hidden behind the header or pushes anything off screen.
- **390×664 stays the hard case: 122×116.** The column there is 599 px. The capture bar (44), the two-row floor (358) and the Verify bar (81) leave 116. No arrangement that keeps all three can make it bigger. Each of the next levers is an owner call:

  | Lever | 390×664 | 428×781 |
  |---|---|---|
  | (current) | 122×116 | 255×233 |
  | capture bar onto the picture (+44) | 172×160 | 305×277 |
  | floor of one and a half rows (+74) | 206×190 | 339×307 |
  | both | 256×234 | 389×351 |

- The suite (`scanLayout.mts`) now fails on either bug. On every phone size and both stream shapes, it asserts:
  - the box's top is at or below the header's bottom;
  - the reticle, as `QuadOverlay` places it from the stream's real `videoWidth`/`videoHeight`, is inside the box with its 4 px clear and below the header;
  - the Verify bar is inside `visualViewport`, and a tap at its centre hits its button;
  - Deck-E's launcher stays off the button;
  - the two-row floor holds;
  - the box is the widest the reticle allows;
  - the box is the same with and without rows.

  Insets are emulated with CDP `Emulation.setSafeAreaInsetsOverride`. Before and after screens are in `deckpal-data/tack-reviews/2026-12-06/reticle/`.
- **The flex split's floors give way too (review of #442).** Where the portrait slot does not apply, the camera and list fall back to a 3:2 split, which had fixed floors of 180 and 140. That covers a phone turned sideways, and a short portrait page whose column, once the header's inset and the Verify bar are off it, is wider than it is tall. Once the header's inset was counted, 390×550 with 47/34 insets had a 293 px column, so those floors plus the 99 px bar pushed Verify 27 px off screen. 844×390 and 926×428 sideways were off screen even before this change. The floors are now capped to the measured column: the camera gets at most 60 % and the list the rest. Verify stays inside `visualViewport`, and the list scrolls inside itself. `scanLayout.mts` asserts this at those three sizes. The camera is small at those sizes (74 px at 844×390, behind the 46 px title row), which the tray redesign will revisit.
