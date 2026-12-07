---
date: "2026-12-06"
title: "Scan tray replaces the list under the camera; processing capped at two"
decided_by: "@cheyras (owner request 2026-12-06; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["scanner"]
supersedes: ["2026-12-05-scanner-camera-fills-the-phone-s-width-the-list-is-one-row-shorter"]
---
## 2026-12-06 — Scan tray replaces the list under the camera; processing capped at two
**Decided by:** @cheyras, owner request 2026-12-06. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:** on the scan step, the review list under the camera is replaced by a **tray**: one sideways-scrolling row of 64 px thumbnails, newest at the left, `SCAN_TRAY_PX` = 110 px tall including its padding. A captured card flies straight down into the tray; nothing parks beside the camera any more. Each thumbnail shows the captured photo and swaps in place to the catalogue image once the card is named. A round badge in its corner says where it is: queued (muted clock), processing (spinner), done (green check), needs you (orange "?"), needs a printing (pink sparkle). A "same card again" scan keeps its copy badge, bottom-left. Tapping a named thumbnail opens a bottom sheet holding that row's existing `FeedEntryCard` (pick a match, printing, quantity, report, remove, Undo).

- **The 12-05 list floor is gone.** `SCAN_LIST_FLOOR_PX` (and the list header/row constants) are removed; `coords.ts cameraSlotHeight(colW, colH, tray = SCAN_TRAY_PX, toolbar)` reserves the tray instead of a list header plus one row. The 12-05 rule that the camera square fills the phone's width stands, and now holds at every measured size with scans in the tray.
- **Where spare height goes.** On a tall phone the camera is capped by the column's width, so there is height left over. The strip sits right under the capture bar, and the tray's own ground runs on below it to the Verify bar, so there is no empty band between the capture bar and the strip.
- **Sideways** (a column wider than tall and under 520 px): the title row folds away and the tray becomes a panel beside the camera, its strip at the bottom by the Verify bar. The camera gets the column's whole height, and keeps it when "Verify (1)" appears: 200 px at 844×390, up from 74.
- **Opening a row's sheet pauses auto-capture without ending the presentation episode** (`presentation.ts suspend()`). The card still under the camera when the sheet closes is compared with its reference and is not taken again; a card swapped or removed meanwhile is a new presentation.
- **Processing is capped at two.** `processingQueue.ts` `MAX_CONCURRENT_PROCESSING = 2`. Captures past the cap wait in FIFO order and show the queued badge. A slot is released when the work settles (success or failure) or the capture is discarded. The identity backstop (`IDENTITY_BACKSTOP_MS`) and the strip re-read's settle deadline start when a capture is **dequeued**, not at the shutter, so a capture that waited in line is not timed out for waiting.
- The verify step, `SwipeReview.tsx` and the Verify (N) bar are unchanged.

**Why:** the owner wanted the camera to be the focus while scanning a stack: the list took a third of the screen to show one or two rows, and cards parked beside the camera were noise. Uncapped processing let a fast scanner start many identifications at once; on a phone they starved each other and the fuses fired on captures that had only been waiting.

**Implications:**
- Measured on the real route (`tests/browser/scanLayout.mts`, fake camera, 12 scans in the tray):

  | Size | Camera before (12-05 list) | Camera now | Tray |
  |---|---|---|---|
  | 428×781 | 275×250 | 428×428 | 110 |
  | 428×845 | 347×314 | 428×428 | 110 |
  | 390×664 | 142×133 | 390×381 | 110 |
  | 390×844 | 346×313 | 390×390 | 110 |
  | 844×390 (sideways) | 74 tall | 200×200 | beside the camera |

  The "before" column is main before #442; #442's own measurements with the list (428×781: 255×233) are the floor the suite now asserts against.

- Reviewing rows during a scan is now one tap per card (open its sheet) instead of reading a list; the full list review is the Verify step.
- Scanning faster than two identifications at a time builds a visible queue rather than slowing every card down.
- `IncomingStack` (the cards parked beside the camera) is no longer rendered on the scan route; `CameraStage` still accepts it for the manual motion fixture.
