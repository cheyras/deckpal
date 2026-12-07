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
import type { FeedEntry } from '../../apps/web/src/scan/ui/types'

// `?seed=N`: N rows already in the list, so the Verify bar is on screen (2026-12-06:
// the bar was pushed off the bottom and no test had a row to make it appear).
const seedCount = Number(new URLSearchParams(window.location.search).get('seed') ?? 0)
const blank = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" rx="4" fill="#3a6ea5"/></svg>')}`
const seedFeed: FeedEntry[] | undefined = seedCount > 0
  ? Array.from({ length: seedCount }, (_, i) => ({
      id: `seed-${i}`, cardId: `sv1-${i + 1}`, matched: true, name: `Seed card ${i + 1}`, setName: 'Scarlet & Violet', setId: 'sv1',
      number: String(i + 1), rarity: 'Common', images: null, capturePreviewUrl: blank, captureBlob: new Blob(), captureId: `seed-${i}`,
      captureTrackId: null, identity: null, confidence: 1, distance: -1, quantity: 1, variantId: null, variants: [],
      printingPicked: false, detectingPrinting: false, alternates: [], capturedAt: Date.now(),
    }) as FeedEntry)
  : undefined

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
  component: () => <Scan seedFeed={seedFeed} />,
})
const router = createRouter({ routeTree: rootRoute.addChildren([scanRoute]), history: createMemoryHistory({ initialEntries: ['/scan'] }) })
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
)
