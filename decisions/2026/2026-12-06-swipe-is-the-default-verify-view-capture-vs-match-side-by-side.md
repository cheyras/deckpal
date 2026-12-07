---
date: "2026-12-06"
title: "Swipe is the default verify view; capture vs match side by side"
decided_by: "Chey (owner request), implemented by Claude Opus 5.5 on behalf of @cheyras"
areas: ["scanner", "web"]
supersedes: []
---
## 2026-12-06 — Swipe is the default verify view; capture vs match side by side
**Decided by:** Chey (owner request), implemented by Claude Opus 5.5 on behalf of @cheyras

**Decision:** The scanner's Verify step (`/scan`, step 2) opens on **Swipe**, not
the list. The List/Swipe toggle stays, and the list view is unchanged.

1. **Swipe walks every card in scan order** (`compare.ts` `swipeQueue`), not
   only the ones that need attention and not the list's current sort. The
   owner's choice "for now".
2. **Swipe can make every edit the list can**, not only yes/no: change the card
   (the list's own `AlternatesPopover`, with the read's candidates, the hash's,
   and the catalogue search), pick the printing, change the quantity, remove
   (discard and retake on a still-unnamed row), and confirm. A change keeps the
   card in front of the reader (it no longer marks the row verified), because
   its printing is still to pick. A right swipe on an unpicked printing still
   does not confirm (2026-12-05, Add waits for every printing).
3. **The capture and the matched catalog image are side by side**, each with a
   **magnified callout of the printed collector number** in the corner:
   bottom-left from Sun & Moon on, bottom-right before (the OCR's `corner` pass
   says which when it read one, else the set id's series). The capture's
   callout quotes what OCR read (badge and number, verbatim) and says nothing
   when nothing was read; the catalog's shows the catalog number. The crop
   rectangles are in `compare.ts`; the capture ones contain the catalog ones
   mapped through `rectify.ts`'s 5 % capture margin and the number-line span
   the OCR bakeoff measured, and the unit tests hold them to both.
4. **A row keeps a small `read`** (number, denominator, set code or badge text,
   corner flag; never the name) after it is named, because `identity` is
   dropped the moment a row is named and the callout needs the read on named
   rows too.

**Why:** The owner, on the verify step: "I just want to make sure that they are
able to make the changes they need on that swipe view, rather than it just
being, you know, yes, that's correct, or no, that's not", and the capture next
to the match "so they can look at both and say, yeah, that's obviously the
right one, without having to go back through their cards physically", with the
numbers magnified in both "see, these are the same".

**Implications:**
- Commit is unchanged: `commit.ts`, the commit gate, "Add waits for every
  printing", and the printings-load effect. "Pick printings for N cards" in swipe
  brings that card to the front of the walk (it scrolled the list before, which
  swipe does not show).
- The callout is an `<img>` cropped with percentages (`magnify`), no canvas and
  no second decode. If `CAPTURE_MARGIN` or the rectified size changes, re-check
  `CAPTURE_NUMBER_REGION` (the tests will fail if it stops containing the mapped
  catalog region).
- Browser check: `tests/browser/scanVerifySwipe.mts` drives every action from
  swipe at four iPhone Safari sizes and screenshots each state.

**Review round (PR #446):**
- A card the reader picked (`namedBy: 'reader'`) is no longer renamed by a
  late machine answer, confirmed or not (`feed.acceptsLateCorrection`). Change
  in swipe still does not confirm; Confirm is its own step.
- Swipe walks the feed (scan order, edited in place), never the sorted list
  view, so a tie on the capture clock cannot reorder the walk after a rename.
- The callout is a real inset: the number line alone, enlarged about 2x on the
  capture (which keeps the quad's vertical slack) and 2.5-3.5x on the catalog,
  in the corner. The images are width-bound side by side, so on a tall phone
  the spare height shows the two numbers enlarged again, instead of a band of
  nothing above the card.
- Orientation: `rectify.ts` warps a card lying sideways or upside down as it
  lies, and nothing records which. Where there is no read (a read off the number
  rows means it was upright), the capture offers a quarter-turn control; the
  turn applies to the image and the crop follows it (`compare.turnTransform`).
- The image ladder resets when the row's card changes and skips a failed URL
  once, and the direct Storage URL is requested CORS-mode, as `CardImage` does.
