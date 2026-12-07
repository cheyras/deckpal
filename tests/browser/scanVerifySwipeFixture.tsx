// The real /scan route with a batch already scanned, for the VERIFY step's
// swipe review (scanVerifySwipe.mts, 2026-12-06): capture and match side by
// side, each with a magnified callout of the printed number. The rows carry
// card-like images with their collector numbers printed where a real card
// prints them, so a callout that crops the wrong place shows it: a capture
// (the card warped into 480×670 with rectify.ts's 5 % margin, a little off
// square and soft, on a table) and a crisp catalog image.
//
// Four rows, in scan order: a confident card, a needs-you card, a vintage card
// whose printing is still to pick, and a card the picture hash named with
// nothing read. The fixture server (scanVerifySwipe.mts) answers /api/cards/:id
// and /api/search; nothing leaves the machine.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import '../../apps/web/src/theme.css'
import { Scan } from '../../apps/web/src/routes/Scan'
import { initialIdentity } from '../../apps/web/src/scan/ui/identity'
import type { FeedEntry, FeedVariant } from '../../apps/web/src/scan/ui/types'
import type { ScanCandidate } from '../../apps/web/src/lib/api'
import { cardArt, type CardArt } from './scanVerifySwipeArt'

const svg = (body: string) => `data:image/svg+xml,${encodeURIComponent(body)}`

const PIKACHU: CardArt = { name: 'Pikachu', hp: 60, hue: 52, era: 'modern', badge: 'SVI EN', number: '063/198', mark: 'G' }
const CHARMANDER: CardArt = { name: 'Charmander', hp: 70, hue: 14, era: 'modern', badge: 'MEW EN', number: '004/165', mark: 'G' }
const CHARIZARD: CardArt = { name: 'Charizard', hp: 120, hue: 8, era: 'vintage', number: '4/102' }
const EEVEE: CardArt = { name: 'Eevee', hp: 60, hue: 32, era: 'modern', badge: 'SSH EN', number: '125/202', mark: 'D' }
const FLAREON: CardArt = { name: 'Flareon', hp: 110, hue: 6, era: 'modern', badge: 'SSH EN', number: '026/202', mark: 'D' }
const CHARMELEON: CardArt = { name: 'Charmeleon', hp: 90, hue: 18, era: 'modern', badge: 'MEW EN', number: '005/165', mark: 'G' }

const catalog = (a: CardArt) => {
  const url = svg(cardArt(a, 'catalog'))
  return { low: url, high: url }
}
const capture = (a: CardArt, tilt: number, sideways = false) => svg(cardArt(a, 'capture', tilt, sideways))

// Variant ids are unique across the catalog, as they are in production
// (feed.runningOwned counts copies of a printing by its id).
const variants = (base: number, ...names: string[]): FeedVariant[] =>
  names.map((displayName, i) => ({ variantId: base + i, displayName, isPrimary: i === 0, kind: i === 0 ? 'normal' : 'reverse', tier: 'standard', ownedQuantity: 0 }))

const candidate = (cardId: string, a: CardArt, setId: string, setName: string, number: string, from?: 'read'): ScanCandidate => ({
  cardId, name: a.name, number, setId, setName, rarity: 'Common', images: catalog(a), distance: null, confidence: null, ...(from ? { from } : {}),
})

const t0 = Date.now() - 60_000
const base = (id: string, at: number) => ({
  id, captureId: id, captureBlob: new Blob(), captureTrackId: null, capturedAt: t0 + at, quantity: 1, detectingPrinting: false, verified: false, identity: null,
})

const seedFeed: FeedEntry[] = [
  {
    ...base('row-pikachu', 1000),
    cardId: 'sv1-63', matched: true, name: 'Pikachu', setName: 'Scarlet & Violet', setId: 'sv1', number: '063', rarity: 'Common',
    images: catalog(PIKACHU), capturePreviewUrl: capture(PIKACHU, -1.2),
    read: { number: '063', denominator: '198', setCode: 'SVI' },
    confidence: 0.97, distance: 3, namedBy: 'phash', variantId: 10, variants: variants(10, 'Normal', 'Reverse Holofoil'), printingPicked: true,
    alternates: [],
  },
  {
    ...base('row-needs-you', 2000),
    cardId: null, matched: false, name: '', setName: '', setId: null, number: '', rarity: null, images: null,
    capturePreviewUrl: capture(CHARMANDER, 1.5),
    read: { number: '004', denominator: '165', setCode: 'MEW' },
    identity: { ...initialIdentity(), phase: 'needs-you', read: { name: 'Charmander', number: '004', denominator: '165', setCode: 'MEW', ms: 0, pass: 'roi' } },
    confidence: 0, distance: -1, variantId: null, variants: [], printingPicked: false,
    alternates: [
      candidate('sv3pt5-4', CHARMANDER, 'sv3pt5', '151', '004', 'read'),
      candidate('sv3pt5-5', CHARMELEON, 'sv3pt5', '151', '005'),
    ],
  },
  {
    ...base('row-charizard', 3000),
    cardId: 'base1-4', matched: true, name: 'Charizard', setName: 'Base Set', setId: 'base1', number: '4', rarity: 'Rare Holo',
    images: catalog(CHARIZARD), capturePreviewUrl: capture(CHARIZARD, 0.8),
    read: { number: '4', denominator: '102', setCode: null, corner: true },
    confidence: 0, distance: -1, namedBy: 'ladder', variantId: 30, variants: variants(30, 'Unlimited Holofoil', '1st Edition Holofoil'), printingPicked: false,
    alternates: [],
  },
  {
    ...base('row-eevee', 4000),
    cardId: 'swsh1-125', matched: true, name: 'Eevee', setName: 'Sword & Shield', setId: 'swsh1', number: '125', rarity: 'Common',
    images: catalog(EEVEE), // Captured lying sideways, and nothing read: the reader turns it upright.
    capturePreviewUrl: capture(EEVEE, -0.6, true),
    read: null,
    confidence: 0.94, distance: 5, namedBy: 'phash', variantId: 50, variants: variants(50, 'Normal', 'Reverse Holofoil'), printingPicked: true,
    alternates: [candidate('swsh1-26', FLAREON, 'swsh1', 'Sword & Shield', '026')],
  },
]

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
