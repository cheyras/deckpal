---
date: "2026-12-06"
title: "Loading pass: derived micro/mini card tiers, blur-up, batched deck index"
decided_by: "Chey (owner request: make loading phenomenal); built by Claude Opus 5.5"
areas: ["frontend", "catalog", "decks"]
supersedes: []
---
## 2026-12-06 — Loading pass: derived micro/mini card tiers, blur-up, batched deck index
**Decided by:** Chey (the owner asked for a performance pass "so loading is phenomenal", 2026-12-06 Tack review); built by Claude Opus 5.5

**Decision:**
- **Two derived card tiers, made on request and never stored.** The cloud image
  function answers `…/{localId}/micro.webp` (24 px wide, webp q40, about 300 B) and
  `…/{localId}/mini.webp` (150 px, q60, about 6 KB).
  - Both are made from the stored `low`.
  - They write nothing: no bucket object, no `image_asset` or `image_object` row.
  - Responses carry a week-long edge cache (`s-maxage` 30 days). They are not
    immutable, because a refresh can swap a card's art.
  - `parseDerivedCardPath()` is the only parser that accepts them.
- **Blur-up in the shared card image.** `CardImage`, and the new `ArtFill` for
  caller-sized boxes, draws `micro` scaled to 1.14 and blurred under the real art.
  - The real art fades in over it in 420 ms, using opacity only.
  - Art already in cache shows at once, with no fade.
  - Reduced motion turns both transitions off.
  - The placeholder sits in the image's own box, so nothing shifts.
- **`mini` is offered as a `150w` srcset candidate.** Small renders state their real
  `sizes`: scanner feed 60px, swipe review 34px, alternates 26px, the Deck-E chat
  cards 28 to 44px, and the Deck-E grids. A thumbnail of 50 CSS px or less on a 3x
  phone then downloads 6 KB instead of `low`.
- **/lists uses the shared component.** The cover mosaic drew raw `<img src={low}>`
  through the image function, so it paid a function call and a 302 per tile, with no
  placeholder. It now uses `ArtFill`, which fetches the object directly behind a blur.
  - It stays capped at `low`, the tier it has always drawn.
  - The cells now get the equal rows the grid always declared. Before, the first
    image's natural height stretched row one, so the second row showed as slivers.
  - The recycle bin waits for the lists to load before it draws. That removes the
    page's whole layout-shift score of 0.24 to 0.29.
- **`GET /decks` is one batched read.** It used to run about six serial queries per
  deck: rows, owned prints, card types and a reprint oracle for each deck.
  - Now one rows query for all decks (`dc.deck_id = ANY($1)`) and one card-type
    query.
  - Plus one reprint oracle per format over the union of facts.
  - The index skips owned prints, which it never showed.
- **Deck-E stops costing the page while it is invisible.**
  - The render loop skips frames while he is dormant: scale zero, no tween or
    flight, no queued legs, no dirty station.
  - The warm-up waits for the page's own network to go quiet (`whenPageQuiet`), not
    for `load`. Before, it fetched about 545 KB during the set grid's image burst.
- **The set logo loads at low priority** (`fetchpriority="low"`).

**Why:**
- **Measured first.** Playwright, iPhone 13 profile, 150 ms RTT, 1.6 Mbps down, 4x
  CPU, QA account at the owner's scale (15 decks, smart lists of 107 to 188 cards):
  - Production `/api/decks` took 3.1 s unthrottled.
  - On /lists the mosaic showed nothing until each proxied tile arrived.
  - On the me06 set page, grey boxes stayed for more than 2.5 s after a fast scroll,
    LCP was 24 to 25 s, and there were 41 to 43 long tasks (about 9 s). Most were
    Deck-E's render loop.
- **Two tiers, because one cannot do both jobs.** The two needs are about 13x apart
  in size:
  - **The placeholder** must arrive in one round trip for 50 tiles at once. 24 px is
    about 300 B (measured: 16w 196 B, 32w 484 to 560 B, 64w 1.5 KB).
  - **The small render** must look sharp. A 44 px thumbnail on a 3x screen needs
    about 130 real pixels, and 150w is about 6 KB.
- **Derived, not stored.** Storing either tier is a production bucket write and a
  manifest backfill across about 23k cards. That is B9 work, and these bytes are a
  pure function of `low` (B6). Deriving them in the function the bucket already
  sits behind adds no new state to keep correct.
- **Not a mesh gradient or blurhash.** Either would need a stored per-card value, so
  a migration and a production backfill. Either would also be less faithful than a
  real 24 px image of the card, and would need a decoder in the client. The micro is
  a few hundred bytes the browser decodes natively.

**Implications:**
- **Cost.** One function call per card per tier per edge-cache miss, then CDN hits
  for a week. A resize from `low` is about 5 to 15 ms of sharp.
  - To serve these straight from the bucket later, bake them as objects:
    about 23k cards × 6.3 KB ≈ 145 MB.
  - That is a B9 production write and was not done here.
- **Self-host is unchanged.** It has no object tier, so `derivedArtUrl()` is null.
- **Verification after deploy:**
  - `node golden-decks.mjs diff` (evidence folder): the batched `/decks` must equal
    the saved payload.
  - `node api-timing.mjs`: the new `/decks` time.
- **Not done.** The client still fetches each deck's art one by one (`useDeckArt`),
  which the deck-box owner's lane covers. Oversized set logos (me06 is 447 KB) need a
  production re-encode (B9).
