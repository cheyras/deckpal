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
  component: Scan,
})
const router = createRouter({ routeTree: rootRoute.addChildren([scanRoute]), history: createMemoryHistory({ initialEntries: ['/scan'] }) })
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
)
