---
date: "2026-12-05"
title: "Catalog hardening: URL state, search paging and missing-progress totals"
decided_by: "Claude Fable 5.2, on behalf of Chey (hardening pass; owner to review)"
areas: ["frontend", "api"]
supersedes: []
---
## 2026-12-05 — Catalog hardening: URL state, search paging and missing-progress totals
**Decided by:** Claude Fable 5.2, on behalf of Chey (hardening pass; owner to review)

**Decision:** Six rules for the catalog pages, each from a defect reproduced against
production on this date.

1. **Free-text search params are read as text whatever JSON made of them.** The router
   JSON-parses search values, so a link the app did not build (`/search?q=151`,
   `?card=4`) delivers a number. `text()` in `routes/searchParams.ts` keeps numbers and
   booleans as their text for `q` and `card`; objects, arrays and null still fall back.
2. **The Pokédex index keeps generation, ownership and search in the URL**
   (`routes/dexSearch.ts`), with defaults stripped and every change a history REPLACE.
   The species page's back pill, which is a link and not `history.back()`, carries the
   filters the index was left on (in memory, for this visit only).
3. **Typing in a search box replaces the history entry; everything else pushes.** A patch
   that only changes `q` (`isTypingPatch`) is the box being typed in. Sort, filter, view
   and page changes remain steps Back returns to. The list route also strips its default
   params, as the set, deck and search routes already did.
4. **`GET /search` orders by a unique key, escapes LIKE wildcards, and reports the real
   total on a page past the end.** The order now ends `, c.number_sort ASC, c.id ASC`.
   `escapeLike()` (`apps/api/src/http.ts`) is applied to `/search` `q`/`attack`/`ability`,
   the set page's `q` and the Pokédex `q`. An empty page beyond page 1 counts the same
   filter instead of reporting 0. The web page separately sends an empty later page to the
   last page (or the first, when the count is unknown).
5. **A set with no `user_set_progress` row reports catalog totals with owned 0.**
   `GET /sets/:setId` counts the three denominators by `recomputeSetProgress`'s own
   definitions when the caller has no row. The header additionally never prints a
   fraction of zero: Standard set falls back to the set's card count, other goals read
   "0 Collected".
6. **A catalog 404 is "<Thing> not found"; any other failure offers Retry.**
   `errorState()` in `lib/siteMeta.ts` is the on-page twin of `errorMeta()`.

**Why:**
- `/search?q=151` silently became a bare `/search`; `?card=4` on Base Set never opened
  Charizard. Deck-E writes such links in chat.
- Browsing Gen 7 of the Pokédex, opening a species and going Back reset to "All".
- Typing "pikachu" with two pauses added three history entries.
- Paging `q=1&sort=number` returned 720 rows over 12 pages of which 474 were distinct;
  `q=%` matched all 21,455 cards; `q=pikachu&page=999` said "No cards match" for 231.
- Signed in, an untouched 102-card set read "0 / 0 Collected" — every set, for a new
  account.
- A mistyped card URL read "Something went wrong / No card 'swsh9-TG30'", and a real
  outage had no Retry.

**Implications:**
- **The three API changes were not run against a real Postgres.** They are pinned by
  mocked-client tests that drive the real handlers (`search-paging.test.ts`,
  `set-progress-baseline.test.ts`); `pnpm dev` talks to production's API, so only the web
  changes were exercised in a browser. Run the integration suite before deploying.
- The baseline count is one extra query on a signed-in set read with no progress row,
  and the past-the-end count is one extra query only on an empty page > 1.
- Series pages still read missing progress rows as 0 totals; they show a percentage, not
  a fraction, so nothing wrong is printed, but the denominators there are still absent.
- `search_cards` (agent tools) has its own SQL and was not changed here.
- A new catalog page with a search box should use `text()`, `isTypingPatch()` and
  `stripSearchParams`; a new record page should render failures through `errorState()`.
