# Browser boundary checks

Run `pnpm exec playwright install --with-deps chromium webkit` once, then `pnpm test:browser`.
Build `@deckpal/storage` and `@deckpal/matching` first on a clean checkout.
`pnpm test:deploy-assets` runs the asset controls without starting a browser.
The workflow uses Node 24 and a frozen pnpm lockfile.

`profileOwnedCards.mts` builds the real Profile page against a local signed-in
fixture at 390px and 1440px. It asserts one bounded owned-cards request on page
load, one more when the showcase picker opens, one more when Load more is
pressed, and no species-detail fan-out. It also checks the showcase search's
keyboard focus ring on its rounded container and captures focused and unfocused
states. The 49th card must become reachable.

`agentAccess.mts` (suite `agent-access`) drives Profile → Agent access at 1280px
and 390px over a local `/api/tokens` fixture. It checks four things. A read-only
token is labelled **Read only** in the list. **New token** offers the consent
screen's two choices as one named radio group, with Read and change by default.
Choosing Read only, by keyboard, sends `scope: "read"`, and the default sends
`"full"`. If an API ignores scope and mints full access anyway, the new token is
revoked and its secret is never shown. Screenshots of each state go to
`agent-access/` in the artifact directory.

The runner discovers `tests/browser/*.mjs` modules. A module registers an
independent branch by exporting `browserSuites(context)`, which returns an array
of `{ name, run }` entries. Each name must be unique, and `run` is async. A new
browser branch belongs in its own file; no runner registration edit is needed.
Helper modules without that export are imported but do not register a branch.
Each branch must own its build output, fixture server and browser contexts so
the runner can execute up to four branches concurrently.

Reports and screenshots go to `TEST_ARTIFACT_DIR` (default `.cache/browser-tests`).
A local installation can set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` and
`PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH`; CI installs the Chromium and WebKit
revisions selected by pinned Playwright 1.63.0.

The SPA is built twice into owned temporary directories using the real Vite
configuration: cloud at `/`, self-host at `/deckpal/`. The strict server rejects
requests outside the mount, unknown API paths and missing static assets. Cloud's
synthetic Supabase URL is the same loopback server, including image fixtures.
The installed Stripe loader's exact SDK URL is fulfilled locally with an inert
stub; no third-party request reaches the network. Every other external request
fails. This suite does not test Stripe, real storage or Postgres.

## Auth return path (UXC-06 / SEC-05)

`tests/browser/authReturn.mjs` is the one check that signs in for real rather
than planting a session in `localStorage` (`admin.mjs`'s `signIn()`, used by
every other check here): the redirect it verifies — landing back on the page
that required sign-in, instead of always on `/series` — lives in code that
only runs after a genuine `supabase.auth.signInWithPassword()` call resolves.
Its own fixture server answers `POST /auth/v1/token?grant_type=password` with
a fake session, built from the installed `@supabase/auth-js` package's actual
response contract rather than assumed. No real account and no network egress:
`VITE_SUPABASE_URL` points at this same loopback server. It drives the rail's
locked "My Lists" row from signed out, at desktop and 390px, and asserts the
row opens the Sign In tab (not Sign Up) and lands on `/lists` after signing in.

Catalog responses are local fixtures assembled with the production announcement
selection, mapping and ordering helpers. Active, expired and normalized-name
suppression run independently of wall-clock time. The built UI must show complete
titles/dates/logos, exclude placeholders from counts and navigation, and preserve
real-row links at 1280 and 390 pixels. The separate database lane tests real SQL.

The test-only Vite entry imports actual DeckeChat and DeckeScreen. It is absent
from production entries/routes. A separate TypeScript check checks component
props. Tailwind explicitly scans the production components, with a rendered
position assertion guarding against an unstyled fixture.

Coverage replacing chatAccessibility source regexes:

| Previous source assertion | Rendered behavior |
| --- | --- |
| Polite, atomic live region and separation from messages | Persistent region is empty while busy; streaming text has no live ancestor; completed response announces |
| Expansion state, controlled ID and focus styles | Actual button expands with Enter, collapses with Space, retains its controlled region ID and visible keyboard focus |
| Tool mapper and retry callback wiring | Legacy ok/declined chip displays Cancelled; failed tool's real retry control reports its call ID |
| Named greeting, subhead and opener props | /me name reaches greeting; chosen persisted subhead renders; three openers fill without sending and rotate on reopening |
| Spent-credit branch and low-credit header | Low label renders; zero credits replace the textbox while transcript remains readable |
| Composer padding prop | Computed 20px mobile empty/12px desktop empty and 40px transcript bottom padding |
| Dismiss handlers and all three guards | Actual component receives child click, background drag, selection release and plain background click; only the last dismisses |
| Experimental label | Badge appears in the actual chat header |
| Motion policy | Actual reduced-motion chevron has zero transition; one small static guard retains the ban on literal blanket 0.01ms overrides |

Deployment checks derive local logos from the actual announcement metadata,
verify tracking and both ignore files, and keep marketing/character controls and
unrelated caches excluded. Removing each exact exception in a scratch matcher
must exclude the logo. Omitting each logo from a scratch copy of the real build
must fail the actual build gate. Git supplies gitignore-compatible matching;
the Vercel CLI and deployment service are not invoked.

## Deck-E states a reader has to act on

`checkDeckeStates` in `tests/browser/chat.mjs` runs in Chromium and WebKit at 390
and 1440. For a held deck edit and a paid deep call it asserts that the phone park
box does not intersect the card's headline, rows, price or buttons. At desktop it
asserts that everything to be read sits in the column he stands beside. It also
checks that the dry run renders as named card rows, that the price line and the
Top-up swap appear when the balance is short, and that the status reads "Waiting
for your OK" with no Stop. The out-of-credits card must be the registered floor
and must stay clear of him. Each notice must offer its one action, and a meter-refused
row must offer Top up instead of Try again. A deck page must lead with deck
questions. Over the real hook and fetch, a held wallet must get the wallet and
never a top-up, and Try again must resend the last question. The character itself
is not drawn here (no WebGL), so the park box is the geometry under test, and it
is the box `DeckeHost` flies him to.

## Administration DataTable coverage

`tests/browser/admin.mjs` exercises the real DataTable in Users,
Roles, Audit, credit packs/orders and the user-detail ledger at 1280 and 390px
in both builds. Fixtures span multiple pages, including a matching user outside
page one. Cases check server filter/limit/offset requests and totals, complete-list
role/pack sorting and aria-sort, page-size/reset behavior, fixed ledger pages,
late/failed query withholding, disclosures and protected/read-only actions.
Layout checks require one semantic table, contained document width, visible
keyboard focus and actual rightward scrolling from the left edge of the inner
region. Role action geometry must keep all three buttons on one line inside
their cell at both widths. The real design catalog is also exercised for
discovery, search, paging and error-mode reset after retry. Exact fictional
card/set requests from its existing examples are answered locally; arbitrary
unknown requests still fail.

The complete isolated browser suite passed 57 groups on 2026-09-14, including
these table checks. Desktop and 390px screenshots were directly reviewed.
Artifacts include full-page PNGs and viewport JPEGs for table/gallery review;
inspect the current run's results and screenshots when changing this code.

The co-located DataTable gallery uses fictional records and the same primitive.
Core tests cover controlled paging and semantic/state behavior; browser checks
exercise built SPA interaction. Neither local fixture lane proves live database
filtering, production authorization, Stripe processing or deployment. This UI
change adds no API, schema or production test target.

## Collection, list and deck writes

`tests/browser/writes.mjs` signs in to the cloud build at 1280 and 390px and
drives the set grid's counters, a list and a deck against a fictional set whose
write endpoints can be slowed, reordered (each later request answers faster),
failed with a 500, or cut off with Playwright's offline mode. It asserts the
visible count, the announced message and what the fixture server ended up
holding: taps made during a save are kept and coalesced, answers never overlap
or apply out of order, the set is not re-downloaded per tap, a failure rolls
back with a Retry that works, a form failure stays inline with the typed input
intact, and the counters stay disabled offline while a deck edit explains that
it is offline. Failure-state screenshots are written for both widths.

## Scanner review list

`tests/browser/scanReviewList.mts` (suite `scan-review-list-proof`) mounts the
real review list, action bar, Deck-E launcher and toaster inside /scan's
document (fixed header, `min-h-screen` shell, the scanner's fixed screen) over
the owner's 2026-11-27 batch, at 428×926 and 390×844 with touch. It replays the
session's wrong-row tap (row 3 put back where it was, a finger at y=322), and
checks that each row's remove sits in its own control line, that a second tap
on a row still sliding into place removes nothing while a settled one does,
that Undo restores the row in place, that no swipe moves the document behind
the screen, that the bin does not follow a new scan under a finger, that the
launcher covers neither the primary button nor the last row, the count chip's
copy, and that window focus does not re-fire the reachability probe. It also
checks that a row's printing select shows nothing as chosen until the reader
picks, and that choosing the primary printing (typed into the focused select,
so `change` fires only on a real change) clears "pick a printing". It checks
that at 1280×800 too, with the launcher against the last row.
`SCAN_LIST_BEFORE=1` measures without asserting, for a before/after.

## Scanner verify: swipe review

`tests/browser/scanVerifySwipe.mts` (suite `scan-verify-swipe-proof`) mounts the
real /scan route (`scanVerifySwipeFixture.tsx`) with four rows already scanned,
each carrying card-like test art (`scanVerifySwipeArt.ts`: the collector number
printed where its era prints it; the capture warped with the 5 % capture
margin, tilted and soft). It opens Verify at 428×781, 428×845, 390×664 and
390×844 (touch, DPR 2) and asserts that it opens on swipe and walks the cards in
scan order; that the capture and the catalog image sit side by side, whole and
apart, each with its number callout inside it, loaded, captioned with exactly
what OCR read (nothing on a row with no read); that each callout is a real
enlargement (at least 1.8x) in the bottom corner, no taller than 30 % of its
image; that the card leaves no band of more than 56 px above it (on a tall
phone the spare height holds the two numbers enlarged again); that a capture
with no read, stored sideways, offers the quarter-turn and turns; that every control is above the
Add bar and takes a tap; and that confirm, change (alternates and catalogue
search), printing (an unpicked one does not confirm), quantity and remove all
work from swipe, with the Add bar and the list agreeing afterwards. Screenshots
of every state go to `$VERIFY_SWIPE_SHOTS`, else `scan-verify-swipe/` in the
artifact directory.

## Scanner layout

`tests/browser/scanLayout.mts` (suite `scan-layout-proof`) mounts the real
/scan route under a memory router (`scanLayoutFixture.tsx`, no account, every
API call a 401) under a copy of AppShell's header (safe-area padding, bar,
border) with Deck-E's launcher and `?seed=N` rows in the tray. Chromium's fake
camera plays a generated portrait 1080×1920 and then a landscape 1920×1080
stream, with the reticle drawn into the frame. Sizes are iPhone Safari's
visible viewports (428×781/833/845, 390×664/700), the full 428×926 and 390×844,
the same two with 47/34 px safe-area insets (Home Screen app; CDP
`Emulation.setSafeAreaInsetsOverride`), and 1280×800. On the phones it asserts
the camera starts below the header, the whole reticle (placed from the
stream's real size as QuadOverlay places it) is inside the box and below the
header, the Verify bar is inside `visualViewport` and tappable with the
launcher clear of it, the tray is `SCAN_TRAY_PX` tall and on screen, the box is as wide as the
reticle allows, the box does not change when the first row lands, and the
longest status lines are not clipped. On desktop it asserts the old flex
split. The engine's model assets do not load under this server; only the
layout is measured (decisions 2026-12-05 "Scanner camera fills the phone's
width", 2026-12-06 "Scan screen starts under the whole header" and "Scan tray
replaces the list under the camera").
A last pass at 390×550 with 47/34 insets and at 844×390 and 926×428 sideways (12 rows each)
asserts the Verify bar stays inside `visualViewport` and tappable when the
column is too short for the portrait slot.
With rows (`?seed=12`) and with a tray in every state (`?tray=mixed`), at
428×781, 428×845, 390×664, 390×844 and 844×390 sideways, it asserts the tray is
one row, newest at the left, each state's badge is drawn, legible and clear of
its neighbours, queued reads neutral, sideways the tray sits beside the camera,
a tap opens the row's sheet (picker scrolled into view), Escape closes only
the top sheet, and every named row loads its printings. `?tray=alone` checks
that new captures leave a reader scrolled to older thumbnails where they were.
`SCAN_LAYOUT_BEFORE=1` measures and screenshots without asserting.

## Scanner picker search

`tests/browser/scanPickerSearch.mts` (suite `scan-picker-search-proof`) mounts
the real Verify list, rows, picker and Add bar (`scanPickerSearchFixture.tsx`)
in AppShell's document over six named cards and the three energies 2026-12-05
could not name, at 390×844, 428×926 and 428×781 with touch, and 1280×800. The
fixture server answers `/api/search` (a slow `gr`, a `grass…`, a 500 for `zzz`)
and 401s everything else. It opens the last row's picker and checks: nothing is
asked before two characters; the read is a chip under the box; typing fast
sends one request per pause and aborts the abandoned one, whose late answer
never renders; the read set's printings lead; no result shows a percentage;
nothing overflows sideways; picking a result names the row and asks for its
printing exactly as a suggestion's pick does; clearing the box brings the
suggestions back without a request; a failed search leaves them. The keyboard
is modelled two ways, since iOS cannot be run here: overlaid (the box must sit
above a 336/346 px keyboard after focus and after results arrive) and shrinking
the page (the viewport set 336/346 px shorter just after the tap; the box must
land below the header and above the Add bar).

## Battles tab: in-person games, archetypes, reviews, digests

`tests/browser/battlesV2.mjs` mounts the deck page's real `BattlesTab`
(`fixture.html?battles`, self-host build) at 1440 and 390px in Chromium, over a
fixture API that rejects any route it does not name. Five logs cover a PTCG Live
game with a Deck-E review and a digest, a game played in person (no raw log), an
`other` game whose digest 404s, a Live game whose digest fails with a 500, and an
`other` game whose digest fails so "View log" is offered and the detail answers
`rawLog: null` — shown as words, never an empty log box.
It asserts the quiet origin words and archetype labels on each row; the
most-faced summary from the list's all-versions record, then re-tallied from the
loaded logs under a version filter; that nothing per-row is fetched until a row
opens, and then the digest exactly once and the raw log only on "View log"; that
an in-person game never requests a digest or log and offers no "View log"; that
a failed digest shows no error and an empty review renders nothing; that the
review's injected `<script>`, `<img onerror>`, `javascript:` link and remote
image stay inert text; a visible keyboard focus ring; no shift after the detail
paints; and no sideways scroll.

The `battles-bin` case (1280 and 390px) runs the recycle bin (migration 087)
against the same fixture, which keeps live logs and a bin of two and allows only
the battle-log DELETE and restore routes. It deletes a game and asserts that the
confirm says where it goes, not "can't be undone"; that the toast's Undo restores
it; that the collapsed "Recently deleted" section counts and lists the bin across
versions; that Restore puts a game back; and that "Delete forever" asks first,
then purges (`?purge=true`), after which an empty bin renders nothing. Every
write is checked against the exact route it should hit. Run it alone with
`node --import tsx tests/browser/battlesV2.mjs`; screenshots land in
`TEST_ARTIFACT_DIR` (default `.cache/browser-tests/battles-v2`).
