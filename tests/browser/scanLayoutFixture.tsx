// The real /scan route, mounted with no account (2026-12-05, WI-3): the scan
// step's layout is measured here because the live route needs a sign-in. The
// app header is a stand-in of the shell's own height (`--app-header-h`); the
// fake camera comes from Chromium's `--use-fake-device-for-media-stream`.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import '../../apps/web/src/theme.css'
import { Scan } from '../../apps/web/src/routes/Scan'
import type { FeedEntry } from '../../apps/web/src/scan/ui/types'

// `?seed=N`: N rows already in the list, so the Verify bar is on screen (2026-12-06:
// the bar was pushed off the bottom and no test had a row to make it appear).
const seedCount = Number(new URLSearchParams(window.location.search).get('seed') ?? 0)
const blank = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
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
      <div data-fixture-header className="fixed inset-x-0 top-0 bg-surface-secondary" style={{ height: 'var(--app-header-h)' }} />
      <Outlet />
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
