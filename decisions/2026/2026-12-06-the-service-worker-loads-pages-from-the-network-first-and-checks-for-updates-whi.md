---
date: "2026-12-06"
title: "The service worker loads pages from the network first and checks for updates while open"
decided_by: "Chey (owner: the app must update in the Tack browser); built by Claude Opus 5.5"
areas: ["frontend"]
supersedes: []
---
## 2026-12-06 — The service worker loads pages from the network first and checks for updates while open
**Decided by:** Chey (the owner reported that the app never updates in the Tack browser); built by Claude Opus 5.5

**Decision:**
- **Pages load from the network first.** `apps/web/src/sw.ts` answers a page load from the network and falls back to the precached shell only when the network fails, returns something other than an HTML document, or takes longer than 3.5 seconds.
- **The navigation route goes first.** The precache route is now added after the navigation route (`precache` + `addRoute` instead of `precacheAndRoute`). Otherwise the precache route would answer `/` from the cache.
- **Open pages keep checking for updates.** `apps/web/src/pwa.ts` asks for a newer `sw.js` when the page comes back to the foreground (at most once a minute) and every 30 minutes while it is visible. A long-open page now reaches the update toast.

**Why:** Before this change every page load got the precached `index.html`. With `registerType: 'prompt'`, a new worker takes over only after the user taps the update toast. So a browser that never showed the toast kept the old shell and its old hashed chunks for as long as the old worker lived. Browsers that never show it include an in-app web view like Tack's, and any single-page session where route changes are not navigations.

The owner's Tack capture of 2026-12-06 shows exactly this. After a reload mid-session, the app ran `Decke-runtime-BwkRipOi.js`. The live site no longer serves that chunk (404). The scanner was "far behind" in that browser only.

**Implications:**
- **Online loads are always current**, whether or not anyone taps the toast. Each path also gets its own edge headers instead of the shell's copy.
- **Offline is unchanged:** the precached shell still renders every route.
- **The toast stays.** It now mainly activates the new worker, so precached chunks and offline mode catch up.
- **Verified locally.** A production build was served under `/deckpal/` and the worker was allowed to take control. `index.html` was then edited on disk. The next loads of `/scan`, `/` and `/decks` all got the edited file. With the network off, both `/scan` and `/decks` still rendered from the shell.
