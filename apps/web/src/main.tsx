import { StrictMode, Suspense, useEffect, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createRouter,
  createRootRoute,
  createRoute,
  notFound,
  redirect,
  retainSearchParams,
  stripSearchParams,
  RouterProvider,
  Outlet,
  Link,
  type SearchSchemaInput,
  useRouterState,
} from '@tanstack/react-router'
import './theme.css'
// The premium visual pass. Every rule inside is scoped to `[data-skin='premium']`
// (set by initSkin below), so importing it is inert until the attribute is on —
// which is what makes the pass reversible without a rebuild. See lib/skin.ts.
import './premium.css'
import { initSkin } from './lib/skin'
import { preconnectArtOrigin } from './lib/cardArt'
import { initTopbar } from './lib/topbar'
import { initSettingsSync } from './lib/settingsSync'
import { registerPwa } from './pwa'
import { lazyRoute, type LazyRoute } from './lib/lazyRoute'
import { CARD_SEARCH_DEFAULTS } from './routes/setSearch'
import { AppShell } from './components/AppShell'
import { RootErrorBoundary, RouteErrorFallback } from './components/ErrorBoundary'
import { usePageMeta } from './lib/seo'
import { AuthGuard } from './components/AuthGuard'
import { isPublicPathname, safeNextPath } from './lib/landingRoute'
import { getAccess, hasPermission, useAccess, IDENTITY_CHANGED, ACCESS_CHANGED } from './lib/access'
import { requireVerifiedCapability } from './lib/capabilities'
import { Content, EmptyState } from './components/ui'
import { buttonClass } from './components/ui/Button'
import { ApiError } from './lib/api'
import { Icon } from './components/Icon'
import { isCloudMode } from './lib/supabase'
import { readSession } from './lib/authSession'
import { Auth } from './routes/Auth'
import { Authorize } from './routes/Authorize'
import { ResetPassword } from './routes/auth/ResetPassword'
import { SignedOut } from './routes/auth/SignedOut'
import { validateGlobalSearch, GLOBAL_SEARCH_DEFAULTS } from './routes/globalSearch'
import { validateDexSearch, DEX_SEARCH_DEFAULTS, type DexSearch } from './routes/dexSearch'
import { validateCardSearch } from './routes/setSearch'
import { validateListSearch, LIST_SEARCH_DEFAULTS } from './routes/listSearch'
import { validateDeckSearch, DECK_SEARCH_DEFAULTS } from './routes/deckSearch'
import { DevBackendRibbon } from './components/DevBackendRibbon'
import { deckeEntitled, onDeckeEntitlementChange } from './character/host/entitlement'

// ── EVERY PAGE IS ITS OWN CHUNK (PERF-01) ────────────────────────────────────
//
// These were static imports, which put every page — the admin panel, the
// scanner, Stripe's checkout UI — in the one entry chunk every visitor
// downloaded and parsed before the first card appeared. The names are unchanged,
// so the route table below reads exactly as it did. Each is now a `lazyRoute`:
// the router preloads it on hover and touchstart (`defaultPreload: 'intent'`)
// and awaits it before committing a navigation, and the service worker precaches
// it like any other chunk, so every page still works offline.
//
// THE AUTH PAGES STAY STATIC, ABOVE, and ResetPassword has to: it reads the
// recovery link's error out of the URL at MODULE SCOPE, before auth-js rewrites
// it (see its header), and a lazy module body runs far too late for that. The
// other three are the first page a lapsed session sees and share its `authUi`
// kit — which is also what keeps `landing.css` in the entry CSS, where Profile's
// `.ls-cta` buttons rely on finding it.
const Landing = lazyRoute('./routes/Landing', () => import('./routes/Landing'), 'Landing')
const SeriesIndex = lazyRoute('./routes/SeriesIndex', () => import('./routes/SeriesIndex'), 'SeriesIndex')
const SeriesDetail = lazyRoute('./routes/SeriesDetail', () => import('./routes/SeriesDetail'), 'SeriesDetail')
const SetDetail = lazyRoute('./routes/SetDetail', () => import('./routes/SetDetail'), 'SetDetail')
const CardDetail = lazyRoute('./routes/CardDetail', () => import('./routes/CardDetail'), 'CardDetail')
const SearchResults = lazyRoute('./routes/SearchResults', () => import('./routes/SearchResults'), 'SearchResults')
const PokedexIndex = lazyRoute('./routes/PokedexIndex', () => import('./routes/PokedexIndex'), 'PokedexIndex')
const SpeciesDetail = lazyRoute('./routes/SpeciesDetail', () => import('./routes/SpeciesDetail'), 'SpeciesDetail')
const ListsIndex = lazyRoute('./routes/ListsIndex', () => import('./routes/ListsIndex'), 'ListsIndex')
const ListDetail = lazyRoute('./routes/ListDetail', () => import('./routes/ListDetail'), 'ListDetail')
const DecksIndex = lazyRoute('./routes/DecksIndex', () => import('./routes/DecksIndex'), 'DecksIndex')
const DeckBuilder = lazyRoute('./routes/DeckBuilder', () => import('./routes/DeckBuilder'), 'DeckBuilder')
const Insights = lazyRoute('./routes/Insights', () => import('./routes/Insights'), 'Insights')
const Profile = lazyRoute('./routes/Profile', () => import('./routes/Profile'), 'Profile')
const Credits = lazyRoute('./routes/credits/Credits', () => import('./routes/credits/Credits'), 'Credits')
const Privacy = lazyRoute('./routes/Privacy', () => import('./routes/Privacy'), 'Privacy')
const Connect = lazyRoute('./routes/Connect', () => import('./routes/Connect'), 'Connect')
const Features = lazyRoute('./routes/Features', () => import('./routes/Features'), 'Features')
const Skill = lazyRoute('./routes/Skill', () => import('./routes/Skill'), 'Skill')
const Scan = lazyRoute('./routes/Scan', () => import('./routes/Scan'), 'Scan')
const Devtools = lazyRoute('./routes/Devtools', () => import('./routes/Devtools'), 'Devtools')
const Admin = lazyRoute('./routes/admin/Admin', () => import('./routes/admin/Admin'))
const AdminOverview = lazyRoute('./routes/admin/Admin', () => import('./routes/admin/Admin'), 'AdminOverview')
const AdminUsers = lazyRoute('./routes/admin/Users', () => import('./routes/admin/Users'), 'AdminUsers')
const AdminUserDetail = lazyRoute('./routes/admin/Users', () => import('./routes/admin/Users'), 'AdminUserDetail')
const AdminRoles = lazyRoute('./routes/admin/Roles', () => import('./routes/admin/Roles'), 'AdminRoles')
const AdminSettings = lazyRoute('./routes/admin/Settings', () => import('./routes/admin/Settings'), 'AdminSettings')
const AdminAudit = lazyRoute('./routes/admin/Audit', () => import('./routes/admin/Audit'), 'AdminAudit')
const AdminFeatures = lazyRoute('./routes/admin/Features', () => import('./routes/admin/Features'), 'AdminFeatures')
const AdminAiUsage = lazyRoute('./routes/admin/AiUsage', () => import('./routes/admin/AiUsage'), 'AdminAiUsage')
const AdminDeckeChats = lazyRoute('./routes/admin/DeckeChats', () => import('./routes/admin/DeckeChats'), 'AdminDeckeChats')
const AdminKnowledge = lazyRoute('./routes/admin/Knowledge', () => import('./routes/admin/Knowledge'), 'KnowledgeReview')
const DevKnowledge = lazyRoute('./routes/admin/Knowledge', () => import('./routes/admin/Knowledge'), 'DevKnowledgeReview')

// The two things `RootComponent` mounts on every page and almost nobody sees:
// Deck-E's host (two accounts) and the support prompt (signed in, cloud only).
const DeckeHost = lazyRoute('./character/host/DeckeHost', () => import('./character/host/DeckeHost'), 'DeckeHost')
const SupportPrompt = lazyRoute('./components/billing/SupportPrompt', () => import('./components/billing/SupportPrompt'), 'SupportPrompt')

/** Run `fn` when the main thread is free. Safari has no `requestIdleCallback`. */
function whenIdle(fn: () => void): void {
  if ('requestIdleCallback' in window) requestIdleCallback(fn, { timeout: 4000 })
  else setTimeout(fn, 300)
}

/**
 * Mount an always-on feature once its chunk is here.
 *
 * Not `<Suspense>` around it, for two reasons. Suspending here would suspend
 * `RootComponent`, whose nearest boundary is above the whole app. And rendering
 * an unloaded `lazyRoute` is what triggers its stale-chunk RELOAD — right for a
 * page somebody navigated to, wrong for a background feature on a page they are
 * reading. So this only ever renders it loaded; if the chunk will not come, the
 * feature is simply absent until the next page load.
 */
function WhenLoaded({ page: Page, idle = false }: { page: LazyRoute<ComponentType>; idle?: boolean }) {
  const [ready, setReady] = useState(Page.ready)
  useEffect(() => {
    if (ready) return
    let alive = true
    const load = () => void Page.preload().then(() => alive && Page.ready() && setReady(true))
    if (idle) whenIdle(load)
    else load()
    return () => {
      alive = false
    }
  }, [Page, idle, ready])
  return ready ? <Page /> : null
}

/**
 * Has this device had Deck-E before? Only a hint, never a permission: it lets
 * the host's chunk be fetched ALONGSIDE the first page and the access check
 * instead of after them. Measured on a throttled phone, fetching it only once
 * entitlement came back put the launcher 264 ms later than when the host was in
 * the entry; the launcher is how he first appears, so it must not be later.
 */
const DECKE_HINT = 'deckpal:decke-host'
function deckeHinted(): boolean {
  try {
    return localStorage.getItem(DECKE_HINT) === '1'
  } catch {
    return false
  }
}
function rememberDecke(entitled: boolean): void {
  try {
    if (entitled) localStorage.setItem(DECKE_HINT, '1')
    else localStorage.removeItem(DECKE_HINT)
  } catch {
  }
}

/**
 * Deck-E's host, fetched only for an account that can use him.
 *
 * `deckeEntitled` is the host's own check, so there is one definition of who
 * that is. It decides only when the host MOUNTS: once mounted it stays mounted
 * for this identity (`RootComponent`'s `key` resets it) and its own entitlement
 * effect governs what it shows, exactly as before. Not deferred to idle,
 * because the launcher is how he first appears.
 */
function DeckeHostWhenEntitled() {
  const [entitled, setEntitled] = useState(false)
  useEffect(() => {
    if (entitled) return
    let alive = true
    const ask = () =>
      void deckeEntitled().then((ok) => {
        rememberDecke(ok)
        if (alive && ok) setEntitled(true)
      })
    ask()
    const off = onDeckeEntitlementChange(ask)
    return () => {
      alive = false
      off()
    }
  }, [entitled])
  return entitled ? <WhenLoaded page={DeckeHost} /> : null
}

/** Save-Data is an explicit request not to spend bytes on a guess. */
const saveData = () => !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData

/**
 * From each page, the one a tap there most likely opens — a level down the
 * catalog, or the list or deck behind an index — keyed by route id and warmed as
 * soon as the page has rendered, without waiting for its `load`. Measured on a
 * throttled phone, a set tapped the instant its series page appeared took 1.3 s
 * longer than with every page in the entry while this waited for `load` (the
 * chunk queued behind that page's set logos); warmed on render it is 0.4 s, and
 * a tap one second in is faster than before the split.
 */
const NEXT_PAGE: Record<string, LazyRoute<ComponentType<any>>> = {
  '/': SeriesIndex,
  '/series': SeriesDetail,
  '/series/$series': SetDetail,
  '/series/$series/$set/$number': SetDetail,
  '/pokedex': SpeciesDetail,
  '/lists': ListDetail,
  '/decks': DeckBuilder,
}

/**
 * Then the rest of what somebody is likely to open, once the first page has
 * loaded and the browser is idle, one at a time so it never becomes a long task.
 * Hover and touchstart already preload whatever is under the pointer; this is
 * for a phone's first tap and a first visit, before the service worker has
 * precached anything. The catalog for everyone, the collection for someone
 * signed in.
 */
function prefetchLikelyPages(): void {
  if (saveData()) return
  const queue: LazyRoute<ComponentType<any>>[] = [
    SeriesIndex, SeriesDetail, SetDetail, CardDetail, SearchResults, PokedexIndex, SpeciesDetail,
  ]
  const next = () => {
    const page = queue.shift()
    if (page) void page.preload().then(() => whenIdle(next))
  }
  void getAccess().then((access) => {
    if (access.identity) queue.push(ListsIndex, ListDetail, DecksIndex, DeckBuilder, Insights, Profile)
    whenIdle(next)
  })
}

/** What a navigation shows if the next page's chunk takes longer than `pendingMs` (1 s). */
function RoutePending() {
  return (
    <Content>
      <p role="status" className="text-text-muted">Loading…</p>
    </Content>
  )
}

/** A 4xx other than a timeout or a rate limit: the server has decided, so asking again changes nothing. */
function isSettledAnswer(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60_000,
      gcTime: 24 * 60 * 60_000,
      // One retry for what might be a blip — but not for an answer. A 404 or
      // 403 will say the same thing a second time, and retrying it held a
      // missing list on a blank page for a further second or more before the
      // page could say so.
      retry: (failures, error) => failures < 1 && !isSettledAnswer(error),
      refetchOnWindowFocus: false,
    },
  },
})

window.addEventListener(IDENTITY_CHANGED, () => queryClient.clear())
window.addEventListener(ACCESS_CHANGED, () => {
  void queryClient.cancelQueries({ queryKey: ['admin'] })
  queryClient.removeQueries({ queryKey: ['admin'] })
})

const requireCapability = (permission: string) => requireVerifiedCapability(permission, getAccess, notFound)
const TOOL_PERMISSIONS: Record<string, string> = {
  '/devtools': 'devtools.access', '/scan': 'scanner.use', '/design': 'design.view', '/dev/decke': 'diagnostics.view',
  '/dev/chat-ui': 'diagnostics.view', '/dev/decke-compare': 'diagnostics.view',
  '/dev/scan-harness': 'diagnostics.view', '/dev/quad-labeler': 'scanner.label', '/dev/quad-harvest': 'scanner.label',
  '/dev/knowledge': 'knowledge.review',
}
function SecureOutlet() {
  const pathname = useRouterState({ select: s => s.location.pathname })
  const access = useAccess()
  const localPath = pathname.replace(/^\/deckpal(?=\/)/, '')
  let permission = TOOL_PERMISSIONS[localPath]
  if (localPath === '/admin' || localPath.startsWith('/admin/')) {
    permission = localPath.startsWith('/admin/users') ? 'users.read' : localPath.startsWith('/admin/roles') ? 'roles.read' : localPath.startsWith('/admin/audit') ? 'audit.read' : 'admin.access'
    if (localPath.startsWith('/admin/settings') && !access.permissions.includes('settings.read') && !access.permissions.includes('credits.read')) permission = 'settings.read'
    if (!access.permissions.includes('admin.access')) permission = 'admin.access'
  }
  if (permission && (!access.ready || !access.permissions.includes(permission))) return <Content>{access.ready ? <EmptyState icon="lists" title="Access unavailable" body={access.error ? "Access could not be verified. Reload to try again." : "Your account no longer has access to this page."} /> : <p role="status">Checking access…</p>}</Content>
  return <Outlet />
}

function RootComponent() {
  const access = useAccess()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  // Public by definition, and each for its own reason:
  //   • the marketing landing at `/` and every auth surface — wrapping them in
  //     AuthGuard would bounce the visitor straight to /auth, including off the
  //     page they were just sent to by email;
  //   • the catalog (/series, /pokedex, /search) — the whole point: 20,964 cards
  //     are readable without an account. AppShell still renders the nav for
  //     these; what it does NOT do is mount an authenticated query while signed
  //     out (see isChromelessPathname vs isCatalogPathname).
  const shell = isPublicPathname(pathname) ? (
    <AppShell>
      <SecureOutlet />
    </AppShell>
  ) : (
    <AuthGuard>
      <AppShell>
        <SecureOutlet />
      </AppShell>
    </AuthGuard>
  )
  // Outside AuthGuard on purpose: when the dev server is pointed at production
  // the warning matters most on the signed-out auth screen, which is exactly
  // where you are about to type real credentials.
  //
  // `DeckeHost` is here for a related but stricter reason. `shell` above is two
  // different element trees, and crossing the public/private boundary swaps
  // `<AppShell>` for `<AuthGuard>` at this position — which unmounts everything
  // inside it. Deck-E must survive `/series` → `/decks` with his GL context and
  // his pose intact, so he cannot live in there; a sibling of `{shell}` is the
  // only tree position that survives every in-app navigation. See DeckeHost.
  return (
    <>
      <DevBackendRibbon />
      <div key={'shell:' + access.identity}>{shell}</div>
      <DeckeHostWhenEntitled key={'decke:' + access.identity} />
      {/* A sibling of `{shell}` for the same reason DeckeHost is: crossing the
          public/private boundary swaps <AppShell> for <AuthGuard> at that
          position and unmounts everything inside it. Mounted in there, the
          support prompt would re-run its boot request -- and re-count a
          "visit" -- on every /series -> /decks navigation. Here it mounts once
          per page load, which is the unit visit_count is supposed to count.
          It renders nothing at all when signed out, on a chromeless page, or
          on a deployment with no Stripe -- and its chunk, which carries the
          Stripe payment UI, is not even fetched unless somebody is signed in
          on cloud, and then only once the page is idle. */}
      {access.ready && isCloudMode && access.identity !== '' && <WhenLoaded page={SupportPrompt} idle />}
    </>
  )
}

const rootRoute = createRootRoute({
  component: RootComponent,
})

// `/` is two different things depending on who is asking:
//   • self-host (no Supabase)  → straight into the app, as it always has been.
//     A self-hoster has no signup flow, so a marketing page with a dead
//     "Create your free account" button would be a cul-de-sac.
//   • cloud + signed in         → straight into the app (preserves the old
//     redirect for every existing user and every bookmarked deep link).
//   • cloud + signed out        → the public marketing landing, including for
//     somebody who has signed in on this browser before. The owner's ruling
//     (2026-10-04) reverses issue #50's: deckpal.app is the front door, and its
//     nav carries Sign in for anyone who already has an account.
//
// THE READ IS BOUNDED, AND THIS IS THE ROUTE THAT PROVED IT HAD TO BE. A warm
// read does resolve in a tick out of localStorage — which is what the comment
// here used to claim it ALWAYS did — but inside the 90 s expiry margin, and on
// every load where the stored token has already expired, `getSession()`
// refreshes over the network first, and there is no timeout anywhere in
// `@supabase/auth-js`. `beforeLoad` is awaited before the router renders
// anything at all, so a stalled refresh left `#root` empty: an indefinite blank
// page, which is issue #75. See lib/sessionDeadline.ts.
//
// On timeout we route to `/series` rather than guess. It is public, it renders
// for signed-in and signed-out visitors alike, and it is where a signed-in
// visitor was going anyway — so "I don't know yet" costs at worst a marketing
// page nobody with an account wanted, and never a wrongful bounce to /auth.
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: async () => {
    if (!isCloudMode) throw redirect({ to: '/series' })
    const { session, timedOut } = await readSession()
    if (session || timedOut) throw redirect({ to: '/series' })
  },
  component: Landing,
})

const seriesIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/series',
  component: SeriesIndex,
})

const seriesDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/series/$series',
  component: SeriesDetail,
})

const setDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/series/$series/$set',
  validateSearch: validateCardSearch,
  // Keep default-valued params OUT of the URL (clean canonical URL); carry the
  // chosen view across navigations. wiki: Frontend-Research §A.5.
  search: {
    middlewares: [retainSearchParams(['view']), stripSearchParams(CARD_SEARCH_DEFAULTS)],
  },
  component: SetDetail,
})

const cardDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/series/$series/$set/$number',
  component: CardDetail,
})

const listsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/lists',
  component: ListsIndex,
})

const listDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/lists/$id',
  validateSearch: validateListSearch,
  // Default-valued params stay OUT of the URL, as on the set page. Without
  // this every list link read /lists/<id>?sort=custom&dir=asc&view=grid&own=all&q=
  // — in the address bar, in a copied link, and in the sign-in `next`.
  search: { middlewares: [stripSearchParams(LIST_SEARCH_DEFAULTS)] },
  component: ListDetail,
})

const decksIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/decks',
  component: DecksIndex,
})

const deckBuilderRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/decks/$id',
  validateSearch: validateDeckSearch,
  // Default-valued params (q='', sort=section, tab=cards) stay OUT of the URL.
  search: {
    middlewares: [stripSearchParams(DECK_SEARCH_DEFAULTS)],
  },
  component: DeckBuilder,
})

const insightsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/insights',
  component: Insights,
})

const pokedexIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/pokedex',
  // Generation / ownership / search live in the URL so Back from a species
  // returns to the filtered grid (routes/dexSearch.ts). Defaults stay out of it.
  // Typed as optional input, so the plain `to="/pokedex"` links elsewhere
  // need no `search`.
  validateSearch: (raw: Partial<DexSearch> & SearchSchemaInput): DexSearch =>
    validateDexSearch(raw as Record<string, unknown>),
  search: { middlewares: [stripSearchParams(DEX_SEARCH_DEFAULTS)] },
  component: PokedexIndex,
})

// `?card=<cardId>` opens the card-detail bottom-sheet over the species page
// (leaving it mounted so scroll/owned-filter survive), same pattern as the set
// page. Only present while a card is open.
const speciesDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/pokedex/$speciesId',
  validateSearch: (raw: Record<string, unknown>): { card?: string } => ({
    card: typeof raw.card === 'string' && raw.card ? raw.card : undefined,
  }),
  component: SpeciesDetail,
})

const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/profile',
  component: Profile,
})

// The canonical profile URL is /u/{name}; alias /u/me → the same surface.
const profileAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/u/me',
  component: Profile,
})

// `?card=<cardId>` opens the card-detail bottom-sheet over the scanner match list
// without tearing down the camera/result state.
//
// ── OWNER-ONLY ON PRODUCTION (2026-09-07) ────────────────────────────────────
//
// The scanner ships to production but is OWNER-ONLY, the same shape and the
// same three lines as `/design` and `/dev/decke` below: `beforeLoad` checks the
// server-verified `owner` flag on `/me` and throws `notFound()` for everyone
// else, so for any other visitor — signed in, signed out, or poking at URLs —
// this route is indistinguishable from one that never existed. The identity
// check lives server-side (`DESIGN_EDITOR_USER_ID`); nothing about who the
// owner is appears in this bundle, and if that variable is unset the answer is
// nobody. **It fails closed**, which is the only posture an owner gate may
// have: a network blip or a lapsed session lands in the `catch` and refuses.
//
// The owner's directive was "remove the scanner entirely for anyone that isn't
// me… just like is the case for Deck-E", so the PUBLIC scanner dies here. That
// is the instruction, not a regression.
//
// **THIS ROUTE GATE IS HALF THE ANSWER AND NOT THE INTERESTING HALF.** It
// decides what renders; `apps/api/src/scan/router.ts` decides what the server
// will actually do, and it is gated on the same identity for the same reason.
// Deck-E's postmortem (`apps/api/src/decke/entitlement.ts`) is the record of
// what happens when only one of those two exists: an ordinary signed-in account
// got a full model turn by asking the endpoint directly, while the client gate
// cheerfully drew nothing. Do not remove one of these without the other, and do
// not let them disagree about who the owner is — they read the same flag from
// the same server so they cannot.
//
// COST: nothing extra. Unlike `/dev/decke` this route was already shipping to
// every visitor, and the scan engine's 19 MB of runtime was already route-lazy
// and already excluded from the service worker's precache manifest
// (`vite.config.ts`'s `globIgnores`, whose note explains why). Gating the route
// only narrows who ever fetches it.
const scanRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/scan',
  validateSearch: (raw: Record<string, unknown>): { card?: string } => ({
    card: typeof raw.card === 'string' && raw.card ? raw.card : undefined,
  }),
  beforeLoad: () => requireCapability('scanner.use'),
  component: Scan,
})

// Global cross-set card search — the destination for the header search field.
const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  validateSearch: validateGlobalSearch,
  search: { middlewares: [stripSearchParams(GLOBAL_SEARCH_DEFAULTS)] },
  component: SearchResults,
})

// `?mode=signup` opens the form on the Sign Up tab — the landing page's primary
// CTA links here, and dropping someone on the Sign In tab after they clicked
// "Create your free account" is a needless extra click. `?mode=forgot` gives
// the password-reset request its own shareable URL.
const authRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth',
  validateSearch: (raw: Record<string, unknown>): { mode?: 'signup' | 'forgot'; next?: string } => ({
    mode: raw.mode === 'signup' ? 'signup' : raw.mode === 'forgot' ? 'forgot' : undefined,
    // Same-origin, path-only, and normalised to `pathname+search+hash` by
    // `safeNextPath` (SEC-05) — every gated entry point that bounces here
    // (the rail, AuthGuard, the card sheet, /authorize) writes this param.
    next: safeNextPath(raw.next) ?? undefined,
  }),
  component: Auth,
})

// The OAuth 2.1 "Connect" consent screen (apps/api/src/oauthServer.ts mints
// the authorize URL a client redirects here to). Every param stays an
// untyped string at the route layer — Authorize.tsx does the real validation
// (response_type==='code', S256 PKCE, etc.) because a malformed request here
// must render an in-app error page, not a router-level crash.
const authorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/authorize',
  validateSearch: (raw: Record<string, unknown>) => {
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
    return {
      response_type: str(raw.response_type),
      client_id: str(raw.client_id),
      redirect_uri: str(raw.redirect_uri),
      code_challenge: str(raw.code_challenge),
      code_challenge_method: str(raw.code_challenge_method),
      state: str(raw.state),
      resource: str(raw.resource),
    }
  },
  component: Authorize,
})

// Everything below this line is Supabase-only. A self-host deploy has no
// password-reset email, no hosted sign-out and no account to recover, so these
// routes send self-hosters back into the app rather than rendering a dead end.
const cloudOnly = () => {
  if (!isCloudMode) throw redirect({ to: '/series' })
}

// Target of the recovery link in the reset email. Public: the whole point is
// that whoever opens it is NOT signed in.
const authResetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/reset',
  beforeLoad: cloudOnly,
  // Carried from the `/auth?next=` that sent them to "Forgot password?" in
  // the first place (Auth.tsx sets `redirectTo` on the reset email to
  // `/auth/reset?next=<encoded>`), so "set a new password" ends where
  // sign-in would have. Same predicate as `/auth`'s own `next`.
  validateSearch: (raw: Record<string, unknown>): { next?: string } => ({
    next: safeNextPath(raw.next) ?? undefined,
  }),
  component: ResetPassword,
})

// Where signing out lands — a confirmation, not the login form.
const signedOutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signed-out',
  beforeLoad: cloudOnly,
  component: SignedOut,
})

// What deckpal.app collects and which services receive it. Public and
// chrome-free (lib/landingRoute.ts), because the two places that link here —
// the landing footer and the sign-up form — are read by people with no account.
// Cloud-only like the rest of this block, for a different reason: it describes
// deckpal.app's own processors (Supabase, Stripe, the AI Gateway…), none of
// which a self-hosted copy uses, so on self-host it would be describing someone
// else's service to that copy's users.
const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/privacy',
  beforeLoad: cloudOnly,
  component: Privacy,
})

// How to connect an AI app: the detail behind the landing's Connect section.
// Cloud-only for the same reason as /privacy: the connector URL it teaches is
// deckpal.app's, not a self-hosted copy's.
const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/connect',
  beforeLoad: cloudOnly,
  component: Connect,
})

// How DeckPal works, in full: the detail the landing's short story links to
// (the stage deep dives, example questions, jobs, everything else). Public and
// chrome-free like /connect, and cloud-only for the same reason as the landing:
// it sells deckpal.app's sign-up, which a self-hosted copy does not have.
const featuresRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/features',
  beforeLoad: cloudOnly,
  component: Features,
})

// The agent playbooks (2026-10-14): what a connected AI app follows, linked from /connect. Cloud-only like /connect.
const skillRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/skill',
  beforeLoad: cloudOnly,
  component: Skill,
})

const coreRoutes = [
  indexRoute,
  authRoute,
  authorizeRoute,
  authResetRoute,
  signedOutRoute,
  privacyRoute,
  connectRoute,
  featuresRoute,
  skillRoute,
  seriesIndexRoute,
  seriesDetailRoute,
  setDetailRoute,
  cardDetailRoute,
  listsIndexRoute,
  listDetailRoute,
  decksIndexRoute,
  deckBuilderRoute,
  insightsRoute,
  pokedexIndexRoute,
  speciesDetailRoute,
  profileRoute,
  profileAliasRoute,
  scanRoute,
  searchRoute,
]

// Design-system route. In dev it is the full editor (the Vite plugin serves
// the /__design write endpoints). In production it ships as an OWNER-ONLY
// read-only reference: beforeLoad checks the server-verified `designEditor`
// flag on /me and throws notFound() for everyone else, so the route is
// indistinguishable from a URL that does not exist. The flag's identity check
// lives server-side (DESIGN_EDITOR_USER_ID) — nothing about who the owner is
// appears in this bundle.
const LazyDesignSystem = lazyRoute('./routes/design/DesignSystem', () => import('./routes/design/DesignSystem'))
const DesignSystemRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">
        Loading design system...
      </div>
    }
  >
    <LazyDesignSystem />
  </Suspense>
)
const designRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/design',
  beforeLoad: () => requireCapability('design.view'),
  component: DesignSystemRoute,
})

// Deck-E preview. Ships to production but is OWNER-ONLY, the same shape as
// /design above: `beforeLoad` checks the server-verified `owner` flag on /me and
// throws notFound() for everyone else, so for any other visitor — signed in,
// signed out, or poking at URLs — the route is indistinguishable from one that
// never existed. The identity check lives server-side (DESIGN_EDITOR_USER_ID);
// nothing about who the owner is appears in this bundle, and if that variable is
// unset the answer is nobody. It fails closed.
//
// COST, AND WHY IT IS NOT PAID BY VISITORS. Shipping the route means rollup does
// emit the chunk — about 945 kB of three.js and the character runtime — and the
// character's 5.6 MB of assets sit in public/models. Neither is downloaded by
// anyone who does not open the route, because the import is lazy. What DOES have
// to be prevented is the service worker helpfully precaching them for every
// visitor on first load; `vite.config.ts` excludes both from the manifest, and
// that exclusion is the only thing standing between this route and a megabyte of
// dead weight in every session. Do not remove it without re-reading the note
// there.
const LazyDecke = lazyRoute('./routes/dev/Decke', () => import('./routes/dev/Decke'))
const LazyDeckeCompare = lazyRoute('./routes/dev/DeckeCompare', () => import('./routes/dev/DeckeCompare'))
const LazyChatUi = lazyRoute('./routes/dev/ChatUi', () => import('./routes/dev/ChatUi'))
const DeckeRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">
        Loading Deck-E...
      </div>
    }
  >
    <LazyDecke />
  </Suspense>
)
const deckeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/decke',
  beforeLoad: () => requireCapability('diagnostics.view'),
  component: DeckeRoute,
})

/**
 * `/dev/chat-ui` — every chat surface at once, without a conversation.
 *
 * Same owner gate and the same lazy-chunk reasoning as `/dev/decke`: it is a
 * review surface, not a product page. It does NOT pull the character runtime —
 * it imports the chat components only — so it is cheap in a way `/dev/decke`
 * is not.
 */
const ChatUiRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">Loading…</div>
    }
  >
    <LazyChatUi />
  </Suspense>
)
const chatUiRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/chat-ui',
  beforeLoad: () => requireCapability('diagnostics.view'),
  component: ChatUiRoute,
})

/**
 * `/dev/decke-compare` — the shipped glb beside an optimized candidate, driven
 * in lockstep from one animation frame.
 *
 * Same owner gate and the same lazy chunk as `/dev/decke`, and for the same
 * reason: it pulls the whole character runtime, twice over, and is a review
 * surface rather than a product page.
 */
const DeckeCompareRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">
        Loading Deck-E…
      </div>
    }
  >
    <LazyDeckeCompare />
  </Suspense>
)
const deckeCompareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/decke-compare',
  beforeLoad: () => requireCapability('diagnostics.view'),
  component: DeckeCompareRoute,
})

/**
 * `/dev/scan-harness` — the card-detector bakeoff harness: fixture replay with
 * ground-truth overlays, plus a live-camera tab running the hybrid quad
 * detector on-device.
 *
 * Same owner gate as the other /dev routes. The harness itself is a
 * self-contained HTML artifact loaded into a same-origin iframe by this
 * lazy route, so only whoever opens the route pays for it.
 */
const LazyScanHarness = lazyRoute('./routes/dev/ScanHarness', () => import('./routes/dev/ScanHarness'))
const ScanHarnessRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">Loading…</div>
    }
  >
    <LazyScanHarness />
  </Suspense>
)
const scanHarnessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/scan-harness',
  beforeLoad: () => requireCapability('diagnostics.view'),
  component: ScanHarnessRoute,
})

/**
 * `/dev/quad-labeler` — human-verified quad labeling: capture (or upload) a
 * frame, seed a quad from the shipping detector, correct it by hand (pinch
 * zoom, corner loupe, keyboard nudge), and save it as ground truth for
 * training/evaluating the next detector iteration. Same owner gate as every
 * other /dev route; the component (and the engine chunk it lazy-loads on
 * first use) ships only to whoever opens it.
 */
const LazyQuadLabeler = lazyRoute('./routes/dev/QuadLabeler', () => import('./routes/dev/QuadLabeler'))
const QuadLabelerRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">Loading…</div>
    }
  >
    <LazyQuadLabeler />
  </Suspense>
)
const quadLabelerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/quad-labeler',
  beforeLoad: () => requireCapability('scanner.label'),
  component: QuadLabelerRoute,
})

/**
 * `/dev/quad-harvest` — what the labeler has actually written: every saved row
 * as a thumbnail, with its verdict, its reason code and (for sweep captures)
 * the stage the live pipeline reached, sortable and deletable.
 *
 * THE SAME GATE AS THE LABELER, not a copy of the reasoning. It reads the same
 * `me.labeler` flag, for the same reason, and the API it calls
 * (`GET`/`DELETE /dev/scan-flags`) is behind the same `isLabelerEntitled`
 * middleware — a viewer of the corpus and a writer to it are the same person,
 * and a harvest view open to someone who cannot see the labeler would be a
 * listing of frames photographed in the owner's house.
 */
const LazyQuadHarvest = lazyRoute('./routes/dev/QuadHarvest', () => import('./routes/dev/QuadHarvest'))
const QuadHarvestRoute = () => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center text-text-muted">Loading…</div>
    }
  >
    <LazyQuadHarvest />
  </Suspense>
)
const quadHarvestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/quad-harvest',
  beforeLoad: () => requireCapability('scanner.label'),
  component: QuadHarvestRoute,
})

const adminRoute = createRoute({ getParentRoute: () => rootRoute, path: '/admin', beforeLoad: () => requireCapability('admin.access'), component: Admin })
const adminFeaturesRoute = createRoute({ getParentRoute: () => adminRoute, path: '/features', component: AdminFeatures })
const adminUsageRoute = createRoute({ getParentRoute: () => adminRoute, path: '/usage', component: AdminAiUsage })
const adminDeckeChatsRoute = createRoute({ getParentRoute: () => adminRoute, path: '/decke-chats', beforeLoad: () => requireCapability('decke.improvement.read'), component: AdminDeckeChats })
const adminKnowledgeRoute = createRoute({ getParentRoute: () => adminRoute, path: '/knowledge', beforeLoad: () => requireCapability('knowledge.review'), component: AdminKnowledge })
// The same review screen for a contributor given knowledge.review: /admin needs admin.access, which a contributor never holds.
const devKnowledgeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/dev/knowledge', beforeLoad: () => requireCapability('knowledge.review'), component: DevKnowledge })
const adminIndexRoute = createRoute({ getParentRoute: () => adminRoute, path: '/', component: AdminOverview })
const adminUsersRoute = createRoute({ getParentRoute: () => adminRoute, path: '/users', beforeLoad: () => requireCapability('users.read'), component: AdminUsers })
const adminUserRoute = createRoute({ getParentRoute: () => adminRoute, path: '/users/$userId', beforeLoad: () => requireCapability('users.read'), component: AdminUserDetail })
const adminRolesRoute = createRoute({ getParentRoute: () => adminRoute, path: '/roles', beforeLoad: () => requireCapability('roles.read'), component: AdminRoles })
const adminSettingsRoute = createRoute({ getParentRoute: () => adminRoute, path: '/settings', beforeLoad: async () => {
  if (!(await hasPermission('settings.read')) && !(await hasPermission('credits.read'))) throw notFound()
}, component: AdminSettings })
const adminAuditRoute = createRoute({ getParentRoute: () => adminRoute, path: '/audit', beforeLoad: () => requireCapability('audit.read'), component: AdminAudit })
const adminToolsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/admin/tools', beforeLoad: () => { throw redirect({ to: '/devtools' }) } })
const devtoolsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/devtools', beforeLoad: () => requireCapability('devtools.access'), component: Devtools })
const creditsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/credits', validateSearch: (raw: Record<string, unknown>): { order?: string; checkout?: string; cancelled?: string } => ({
  cancelled: raw.cancelled === '1' ? '1' : undefined,
  order: typeof raw.order === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(raw.order) ? raw.order : undefined,
  checkout: typeof raw.checkout === 'string' ? raw.checkout : undefined,
}), component: Credits })

const routeTree = rootRoute.addChildren([
  devtoolsRoute, adminToolsRoute, devKnowledgeRoute,
  adminRoute.addChildren([adminFeaturesRoute, adminUsageRoute, adminDeckeChatsRoute, adminKnowledgeRoute, adminIndexRoute, adminUsersRoute, adminUserRoute, adminRolesRoute, adminSettingsRoute, adminAuditRoute]),
  creditsRoute,
  ...coreRoutes,
  designRoute,
  deckeRoute,
  deckeCompareRoute,
  chatUiRoute,
  scanHarnessRoute,
  quadLabelerRoute,
  quadHarvestRoute,
])

const router = createRouter({
  routeTree,
  basepath: import.meta.env.VITE_SUPABASE_URL ? '' : '/deckpal',
  defaultPendingComponent: RoutePending,
  defaultPreload: 'intent',
  // QUAL-01: with no `errorComponent`/`defaultErrorComponent` anywhere in the
  // tree, TanStack Router wraps NO route in a catch boundary at all (its
  // `Match.js` resolves the boundary to a no-op `SafeFragment` unless one of
  // the two is set) — a render throw in any route unmounted the whole app.
  // Setting it here alone gives EVERY route its own boundary, because the
  // router applies this as the fallback for every match that doesn't define
  // its own `errorComponent`, one boundary per matched route in the chain.
  // A leaf route's crash is caught by that route's own (nearest) boundary
  // before it reaches its parent, so AppShell's header/rail and the rest of
  // the route tree above the crash stay mounted and interactive. See
  // components/ErrorBoundary.tsx.
  defaultErrorComponent: RouteErrorFallback,
  defaultNotFoundComponent: RouteNotFound,
})

/**
 * TanStack's own fallback, plus noindex. The server answers every path with
 * 200 (the SPA catch-all), so without this an unknown URL like `/foo` was a
 * soft-404 copy of the homepage's title and description. Owner-only routes
 * that throw notFound() for everyone else land here too, which is right: they
 * are not pages for a search engine.
 */
function RouteNotFound() {
  usePageMeta({ title: 'Page not found', noindex: true })
  // Was TanStack's bare `<p>Not Found</p>`: unstyled text jammed into the top
  // corner under the header, with no way on but the back button.
  return (
    <Content>
      <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
        <Icon name="search" size={44} className="text-icon-muted" />
        <h1 className="text-[24px] font-bold text-text-primary">Page not found</h1>
        <p className="max-w-[420px] text-[14px] text-text-muted">
          Nothing lives at this address. The link may be mistyped, or the page may have moved.
        </p>
        <Link to="/series" className={`mt-1 ${buttonClass('primary')}`}>
          Browse cards
        </Link>
      </div>
    </Content>
  )
}

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

// Issue #40: every page on iOS Safari 26 ("Liquid Glass") loaded initially
// scrolled down a hair, with the title cut off under the fixed header until
// the user scrolled up. Root cause is upstream, not ours: TanStack Router
// installs an internal `onRendered` subscriber (unconditionally — it does
// not require the opt-in `scrollRestoration` router option we don't set)
// that ends every route render, including the very first, with
// `scrollTo({ top: 0, left: 0 })` (`@tanstack/router-core`'s
// scroll-restoration.js). scrollY 0 is exactly the state Safari 26 won't
// composite real content behind its translucent status bar for — it paints
// its fallback root colour there instead, which is what "scrolled down,
// title cut off" turned out to be (confirmed: it needs the page scrolled by
// even a device pixel to draw correctly there).
//
// `router.subscribe` fires listeners in registration order (a plain Set),
// and the router's own reset-to-top listener was registered synchronously
// during `createRouter()` above — so this one, registered after, always
// runs after it and gets the final say. It nudges to `scrollY: 1` instead of
// fighting the router for `0`; theme.css's `body { min-height: 100dvh + 1px
// }` reserves that 1px on every page (even ones shorter than the viewport)
// so there is always somewhere to land, and it's discarded (gated on
// `scrollY === 0`) when the browser has just restored a real scrolled
// position on a back/forward navigation — this must never fight that.
router.subscribe('onRendered', () => {
  if (window.scrollY === 0) {
    window.scrollTo({ top: 1, left: 0 })
  }
})

// A11Y-11: SPA route changes were never announced to screen readers — paired
// with A11Y-02's missing skip link, a keyboard/SR user who followed an in-app
// link got no signal anything had happened beyond whatever they noticed by
// exploring. This visually-hidden `aria-live="polite"` region announces the
// new page's `<h1>` on every route render, via the SAME `onRendered`
// subscription the scroll fix above already hooks (registered second, so it
// always runs after the router's own listener and this one, in the order
// this file establishes) — the app sets no per-route `document.title` to
// announce instead, so the heading is the one string that is already true.
const routeAnnouncer = document.createElement('div')
routeAnnouncer.setAttribute('role', 'status')
routeAnnouncer.setAttribute('aria-live', 'polite')
routeAnnouncer.className = 'sr-only'
document.body.appendChild(routeAnnouncer)
// The React app's own mount point — grabbed by id rather than waiting for
// `createRoot` below, since nothing here depends on anything having rendered
// into it yet. `routeAnnouncer` is deliberately a SIBLING of this, not a
// descendant: the `MutationObserver` further down watches this element, not
// `document.body`, specifically so that `announceHeading()` writing
// `routeAnnouncer.textContent` is not itself an observed mutation. Watching
// `document.body` (which `routeAnnouncer` is also a child of) fed the write
// back into the observer as a fresh mutation, which called `announceHeading`
// again, which wrote again — an infinite chain of `MutationObserver`
// microtasks that never let the event loop advance, hanging the tab solid.
// Caught by CI's `browser` job timing out mid-screenshot on a page that had
// gone completely unresponsive, on every load, not by anything in this
// diff's own review.
const appRoot = document.getElementById('root')!

/**
 * The heading's announceable text. A route can give a shared visual heading
 * a more specific live-region message (for example, Administration — Users).
 *
 * SetHeader's `<h1>` (A11Y-04) wraps an `<img alt={set.name}>` on every set
 * that has a logo, which is the common case — `textContent` of an element
 * whose only child is an image is empty, even though the image's `alt` gives
 * the heading a real accessible name. Reading only `textContent` would leave
 * this announcer silent on exactly the busiest page in the catalog.
 */
function headingText(h1: HTMLElement): string {
  const label = h1.dataset.routeAnnouncement?.trim()
  if (label) return label
  const text = h1.textContent?.trim()
  if (text) return text
  return h1.querySelector('img[alt]')?.getAttribute('alt')?.trim() ?? ''
}

function currentHeading(): string {
  const h1 = document.querySelector<HTMLElement>('h1')
  return h1 ? headingText(h1) : ''
}

function announce(text: string): void {
  if (text && routeAnnouncer.textContent !== text) routeAnnouncer.textContent = text
}

let headingWatcher: MutationObserver | null = null
let headingFallback: number | null = null
let announcedPathname: string | null = null
router.subscribe('onRendered', () => {
  const pathname = router.state.location.pathname
  // Search filters, sort, pagination and card sheets can change the URL while
  // staying on the same page. Keep the existing heading watcher and timer;
  // restarting them would turn an unchanged h1 into the generic site title.
  if (pathname === announcedPathname) return
  announcedPathname = pathname
  headingWatcher?.disconnect()
  if (headingFallback !== null) window.clearTimeout(headingFallback)
  const previousHeading = routeAnnouncer.textContent ?? ''
  let fallbackDue = false
  const update = () => {
    const heading = currentHeading()
    // keepPreviousData can leave the old route's h1 mounted while the new
    // query loads. Its text is already in the live region; wait for a distinct
    // heading, or use the title if the destination fails or remains slow.
    if (heading && heading !== previousHeading) announce(heading)
    else if (fallbackDue) announce(document.title)
  }
  update()
  // Keep watching until the next navigation. A query can finish after the
  // fallback, and its real heading should still replace the title.
  headingWatcher = new MutationObserver(update)
  headingWatcher.observe(appRoot, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-route-announcement'] })
  // The timer must run independently: an ErrorState may render once and then
  // produce no more mutations. A later failure also runs update and falls back.
  headingFallback = window.setTimeout(() => {
    headingFallback = null
    fallbackDue = true
    update()
  }, 4000)
})

// Before first paint, so the skin never flashes from classic to premium.
initSkin()
initTopbar()
// Then let the ACCOUNT have the final say: pull the server-side settings and
// apply them over the device cache (migration 049 — "remembered on this
// device only" stopped being the deal). Async on purpose; boot never waits.
initSettingsSync()
// Open the connection to the card-art origin now, not when the first tile asks.
// Card art is served straight off the Storage CDN (lib/cardArt.ts), which is a
// different origin from the app — so without this the first image on a cold load
// pays DNS + TCP + TLS before a single byte of art moves.
preconnectArtOrigin()

// Ask who this is now rather than at first render, which now waits for the
// page's chunk: the Deck-E launcher, the admin rail and every gated page read
// this, and it is the same single request either way. And on a device that has
// had Deck-E, start his host's chunk now too (see `deckeHinted`).
void getAccess()
if (deckeHinted()) void DeckeHost.preload()

router.subscribe('onRendered', () => {
  const next = NEXT_PAGE[router.state.matches.at(-1)?.routeId ?? '']
  if (next && !next.ready() && !saveData()) whenIdle(() => void next.preload())
})

// The first route's chunk is resolved BEFORE React's first commit, not after.
// That commit replaces `#root`'s children, and the inline "Loading DeckPal" card
// in index.html is one of them — so committing while the page's chunk was still
// in flight would swap an explained wait for a blank one, the exact thing #87
// put that card there to stop. Held until here, the card stays up until the
// whole page can paint at once, and index.html's first-paint watchdog, which
// counts `#root` as unpainted while the card is in it, covers a route chunk that
// never arrives as well as an entry that never does. `RouterProvider` sees the
// location already resolved and does not load it twice.
void router.load().catch(() => {}).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* Last resort: catches anything outside the router's per-route boundaries. */}
      <RootErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </RootErrorBoundary>
    </StrictMode>,
  )
  // After the page's own images and data, never competing with them.
  if (document.readyState === 'complete') whenIdle(prefetchLikelyPages)
  else window.addEventListener('load', () => whenIdle(prefetchLikelyPages), { once: true })
})

// Register the service worker + request persistent storage (iOS-eviction guard).
registerPwa()
