---
date: "2026-12-05"
title: "Deck hardening pass: import bounds, honest test hand, deck screens that degrade"
decided_by: "Claude Fable 5.2"
areas: ["decks"]
supersedes: []
---
## 2026-12-05 — Deck hardening pass: import bounds, honest test hand, deck screens that degrade
**Decided by:** Claude Fable 5.2

**Decision:** Six defects found in a hardening pass over the deck screens and their API are fixed, each in its own commit:
- **Import, zero count.** A decklist line whose count is 0, or too large to be an integer, is an unparseable line (`UNRESOLVED_CARD`, with the reader's text), for PTCG Live and Mass Entry alike.
- **Import, line bound.** `POST /decks/import` refuses more than 120 card lines (`IMPORT_MAX_LINES`) with a `400` before any line is resolved.
- **Test Hand.** `GET /decks/:id/testhand` returns `keepable`. When it is false the note names the cause (no cards, no Basic Pokémon, or the mulligan cap ran out) and the modal shows "No keepable hand" with no opponent-draw count.
- **Card art.** Deck rows, add-cards results, the test hand, the buy-missing list and legality thumbnails render through `CardImage`.
- **Tab load errors.** The Battles and History tabs show a sentence and a Retry (`TabLoadError`) when their list fails to load.
- **Long words.** The strategy guide card and the battle review panel use `overflow-wrap: break-word`.

**Why:**
- A `0 Pikachu` line parsed as a card. The dry run accepted it, then the write hit `deck_card`'s `CHECK (quantity BETWEEN 1 AND 60)` and the import failed with a 500 that named no line.
- Import bounded only the text, at 20,000 characters. That is room for about 3,000 short lines, each resolved with sequential queries, so one paste could hold a function and a connection until it timed out. Check and import/fix already bound lines at 60. Import allows 120, twice a legal deck, the same allowance deck odds makes for a list in progress.
- Every deck has no Basic Pokémon until its first one is added. Test Hand on such a deck ran out the 8-mulligan cap and said "Drew 8 mulligans before a keepable hand — your opponent may draw 8 extra cards" above a hand that cannot start a game.
- Bare `<img>` art that failed to load (offline, a cold image tier) drew the browser's broken-image glyph with the card name spilling out of a 37px box.
- The two tabs printed the bare transport error ("HTTP 500") and offered nothing to do about it.
- One unbroken URL in a strategy guide made the whole deck page scroll sideways at 390px. `anywhere`, already used on the review panel, was tried there first and broke table words mid-word ("Match/up"), which is the defect the review panel turned out to have.

**Implications:**
- `drawOpeningHand` still reports 8 mulligans for a deck with no Basic Pokémon; `keepable` is the field that says whether the hand counts. `mulligans` and `opponentDraws` are unchanged in the response.
- A client that sends more than 120 card lines to import now gets a `400`. The web dialog shows it as it shows any refused import.
- The deck thumbnails now take `CardImage`'s direct-CDN path first, like the card grids.
- The web changes were rendered against a mocked API at 1280 and 390, not against a signed-in session on the live backend. Screenshots are under `deckpal-data/hardening-1205/decks/`.
- `API.md` describes `keepable` and both import rules.
