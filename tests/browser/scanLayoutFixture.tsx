// The real /scan route, mounted with no account (2026-12-05, WI-3): the scan
// step's layout is measured here because the live route needs a sign-in. The
// fake camera comes from Chromium's `--use-fake-device-for-media-stream`
// (scanLayout.mts feeds it a portrait or a landscape stream from a file).
//
// The app header mirrors AppShell's own (2026-12-06): `env(safe-area-inset-top)`
// of padding, then the `--app-header-h` bar, then its 1 px bottom border. The
// old stand-in was `--app-header-h` tall and nothing else, so it agreed with a
// scan screen that also forgot the inset, and the suite could not see the
// camera's top slide under the real header in the Home Screen app or Safari
// 26's edge-to-edge page. Deck-E's launcher is mounted as on every page, so the
// Verify bar makes room for it as it does in the app (theme.css data-fab-bar).
import React from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import '../../apps/web/src/theme.css'
import { Scan } from '../../apps/web/src/routes/Scan'
import { DeckeButton } from '../../apps/web/src/character/host/DeckeButton'
import { initialIdentity } from '../../apps/web/src/scan/ui/identity'
import { ScanTray } from '../../apps/web/src/scan/ui/ScanTray'
import type { TrayItem } from '../../apps/web/src/scan/ui/tray'
import type { FeedEntry, FeedVariant, StackItem } from '../../apps/web/src/scan/ui/types'

const params = new URLSearchParams(window.location.search)
// `?seed=N`: N rows already in the list, so the Verify bar is on screen (2026-12-06:
// the bar was pushed off the bottom and no test had a row to make it appear).
// Named, with no printings yet: each must load them (/api/cards/:id).
const seedCount = Number(params.get('seed') ?? 0)
// `?tray=mixed`: a tray of twelve in every state the tray draws (owner request
// 2026-12-06): queued and processing captures, done rows, rows that need the
// reader or a printing, and a "same card again".
const mixed = params.get('tray') === 'mixed'

const svg = (body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88" viewBox="0 0 63 88">${body}</svg>`)}`
/** A capture as the camera takes it: a card on a table, a little dim. */
const photo = (hue: number) =>
  svg(`<rect width="63" height="88" fill="hsl(${hue},12%,30%)"/><rect x="5" y="6" width="53" height="76" rx="3" fill="hsl(${hue},45%,55%)"/><rect x="10" y="14" width="43" height="30" fill="hsl(${hue},30%,75%)"/><rect x="10" y="50" width="43" height="4" fill="#0004"/><rect x="10" y="58" width="30" height="4" fill="#0004"/>`)
/** A card's catalog art: clean, bright, framed. */
const art = (hue: number, name: string) =>
  svg(`<rect width="63" height="88" rx="3" fill="hsl(${hue},70%,52%)"/><rect x="4" y="12" width="55" height="36" fill="hsl(${hue},80%,82%)"/><text x="5" y="9" font-size="6" font-family="sans-serif" font-weight="700" fill="#fff">${name}</text><rect x="4" y="54" width="55" height="28" fill="#fff8"/>`)
const blank = photo(210)

const v = (variantId: number, displayName: string, kind: string, isPrimary: boolean): FeedVariant => ({ variantId, displayName, isPrimary, kind, tier: 'standard', ownedQuantity: 0 })
const TWO = [v(1, 'Normal', 'normal', true), v(2, 'Reverse Holofoil', 'reverse', false)]

let t = Date.now()
function row(id: string, over: Partial<FeedEntry> = {}): FeedEntry {
  t -= 1000
  return {
    id, cardId: `sv1-${id}`, matched: true, name: `Seed card ${id}`, setName: 'Scarlet & Violet', setId: 'sv1',
    number: '1', rarity: 'Common', images: null, capturePreviewUrl: blank, captureBlob: new Blob(), captureId: id,
    captureTrackId: null, identity: null, confidence: 1, distance: -1, quantity: 1, variantId: null, variants: [],
    printingPicked: false, detectingPrinting: false, alternates: [], capturedAt: t,
    ...over,
  }
}

let seedFeed: FeedEntry[] | undefined
let seedStack: StackItem[] | undefined
if (mixed) {
  const capture = (id: string, hue: number, queued: boolean): StackItem => {
    t -= 1000
    return { id, trackId: 1, previewUrl: photo(hue), blob: new Blob(), capturedAt: t, identity: initialIdentity(), queued }
  }
  // Newest first: the two still waiting their turn, then the two being identified.
  seedStack = [capture('q-1', 30, true), capture('q-0', 90, true), capture('p-1', 150, false), capture('p-0', 200, false)]
  const named = (id: string, name: string, hue: number, over: Partial<FeedEntry> = {}) =>
    row(id, { name, cardId: `sv1-${id}`, capturePreviewUrl: photo(hue), images: { low: art(hue, name), high: art(hue, name) }, ...over })
  const done = { variants: TWO, variantId: 1, printingPicked: true }
  seedFeed = [
    named('d-0', 'Pikachu', 50, done),
    row('n-0', { cardId: null, matched: false, name: 'Unidentified card', capturePreviewUrl: photo(320) }),
    named('r-0', 'Pikachu', 50, { ...done, repeatOf: 'd-0' }),
    named('pp-0', 'Gardevoir', 280, { variants: TWO }),
    named('d-1', 'Charizard', 10, done),
    row('o-0', { cardId: null, matched: false, name: 'Lightning Energy', capturePreviewUrl: photo(55), open: { kind: 'energy-type', label: 'Lightning Energy' } }),
    named('pp-1', 'Squirtle', 195, { variants: TWO }),
    named('d-2', 'Bulbasaur', 120, done),
  ]
  // The list keeps scan order (oldest first): the tray sorts newest first itself.
  seedFeed.reverse()
} else if (seedCount > 0) {
  seedFeed = Array.from({ length: seedCount }, (_, i) => row(String(i + 1), { id: `seed-${i}`, captureId: `seed-${i}`, cardId: `sv1-${i + 1}`, name: `Seed card ${i + 1}`, number: String(i + 1) })).reverse()
}

const rootRoute = createRootRoute({
  component: () => (
    <>
      <style>{`:root{--app-header-h:64px;--app-sidebar-w:0px}@media (min-width:1068px){:root{--app-header-h:78px;--app-sidebar-w:240px}}`}</style>
      <header data-fixture-header className="app-header fixed inset-x-0 top-0 z-(--z-chrome) border-b border-border-default bg-surface-secondary" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="flex items-center px-4 text-[15px] font-bold text-text-primary" style={{ height: 'var(--app-header-h)' }}>DeckPal</div>
      </header>
      <Outlet />
      <DeckeButton hidden={false} onOpen={() => {}} onWarm={() => {}} />
    </>
  ),
})
const scanRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/scan',
  validateSearch: (raw: Record<string, unknown>): { card?: string } => ({ card: typeof raw.card === 'string' && raw.card ? raw.card : undefined }),
  component: () => <Scan seedFeed={seedFeed} seedStack={seedStack} />,
})
const router = createRouter({ routeTree: rootRoute.addChildren([scanRoute]), history: createMemoryHistory({ initialEntries: ['/scan'] }) })
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

// `?tray=alone`: the tray by itself, with `window.__trayPush()` adding a capture
// at the left, for the scroll-anchor check (review of #447: a reader scrolled
// to older thumbnails must not see them slide away as new captures land).
function TrayAlone() {
  const make = (i: number): TrayItem => ({ id: `t-${i}`, kind: 'row', state: 'done', previewUrl: photo((i * 37) % 360), art: null, name: `Card ${i}`, repeat: false, arriving: false, capturedAt: i })
  const [items, setItems] = React.useState<TrayItem[]>(() => Array.from({ length: 20 }, (_, i) => make(19 - i)))
  React.useEffect(() => {
    let n = 20
    ;(window as unknown as { __trayPush: () => void }).__trayPush = () => setItems((xs) => [make(n++), ...xs])
  }, [])
  return (
    <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0 }}>
      <ScanTray items={items} onNodeRef={() => {}} onOpen={() => {}} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  params.get('tray') === 'alone' ? (
    <TrayAlone />
  ) : (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  ),
)
