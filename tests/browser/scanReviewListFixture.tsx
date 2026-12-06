// A camera-free /scan for the review list (scanReviewList.mts): the real
// VerifyFeed, rows, action bar, Deck-E launcher and toaster, inside the same
// document Scan.tsx lives in — AppShell's fixed header over a `min-h-screen`
// shell and `.app-content`, and the scanner's own `position: fixed` screen under
// it — over the owner's 2026-11-27 White Flare batch. No camera, no engine, no
// network, nothing signed in: the rows are fixtures and every write is local.
//
// The screen markup mirrors Scan.tsx's (title bar, the Verify bar, the list, the
// action bar; or the camera, the capture bar and the bin) because the bugs this
// exists for are about where things are on that screen, not about the camera.
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../apps/web/src/theme.css'
import { VerifyFeed } from '../../apps/web/src/scan/ui/VerifyFeed'
import { PrimaryActionBar } from '../../apps/web/src/scan/ui/PrimaryActionBar'
import { DeckeButton } from '../../apps/web/src/character/host/DeckeButton'
import { PwaUi } from '../../apps/web/src/components/PwaUi'
import { Icon } from '../../apps/web/src/components/Icon'
import { commitGate, feedTotals, foldCommitLines, printingsToPick } from '../../apps/web/src/scan/ui/feed'
import { useFixedScreen } from '../../apps/web/src/lib/fixedScreen'
import { removeWithUndo } from '../../apps/web/src/scan/ui/undoRemove'
import type { FeedEntry, FeedVariant } from '../../apps/web/src/scan/ui/types'

declare global {
  interface Window {
    harness: {
      mode: (m: 'verify' | 'scan') => void
      land: (name: string) => void
      feed: () => FeedEntry[]
      reset: () => void
      /** Rows with two STANDARD printings and nothing picked (2026-12-05 Add gate). */
      multi: (n: number, quantity?: number) => void
      /** The batch writes the Add bar sent (the real one is api.collectionBatch). */
      writes: () => { variantId: number; delta: number }[][]
      /** An OPEN row first (2026-12-05 WI-8): "Lightning Energy", which printing? MEE's two first. */
      open: () => void
    }
  }
}

const variants = (base: number): FeedVariant[] => [
  { variantId: base, kind: 'normal', displayName: 'Normal', isPrimary: true, tier: 'standard', ownedQuantity: 0 },
  { variantId: base + 1, kind: 'reverse', displayName: 'Reverse Holofoil', isPrimary: false, tier: 'standard', ownedQuantity: 0 },
]
const art = (hue: number, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" rx="4" fill="hsl(${hue} 55% 45%)"/><text x="31" y="48" font-size="8" fill="white" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`,
  )}`

// The owner's batch, in scan order: ten White Flare cards, two Durants, and the
// Lillipup the matcher called a Herdier sitting under the real Herdier.
const BATCH: [string, string, string][] = [
  ['Herdier', '075', 'Uncommon'],
  ['Herdier', '075', 'Uncommon'],
  ['Galvantula', '031', 'Uncommon'],
  ['Cheren', '084', 'Uncommon'],
  ['Durant', '061', 'Common'],
  ['Gothorita', '043', 'Uncommon'],
  ['Energy Retrieval', '082', 'Uncommon'],
  ['Durant', '061', 'Common'],
  ['Joltik', '030', 'Common'],
  ['Gothita', '042', 'Common'],
]
let seq = 0
function row(name: string, number: string, rarity: string): FeedEntry {
  seq += 1
  const id = `cap-${seq}`
  return {
    id, cardId: `sv10.5w-${number}`, matched: true, name, setName: 'White Flare', setId: 'sv10.5w', number, rarity,
    images: null, capturePreviewUrl: art(seq * 37, name), captureBlob: new Blob(), captureId: id, captureTrackId: null, identity: null,
    confidence: 0.81, distance: 12, quantity: 1, variantId: 500 + seq * 2, variants: variants(500 + seq * 2),
    printingPicked: false, detectingPrinting: false, alternates: [], capturedAt: seq, verified: false,
  }
}
const batch = () => BATCH.map(([n, num, r]) => row(n, num, r))

// `?before` replays the list as it shipped before this fix: a remove is a plain
// filter with nothing to undo, and the document behind the screen is left
// scrollable. The components themselves are whatever is in the tree.
const BEFORE = new URLSearchParams(location.search).has('before')

function Screen() {
  const [feed, setFeed] = useState<FeedEntry[]>(batch)
  const [mode, setMode] = useState<'verify' | 'scan'>('verify')
  const [toast, setToast] = useState<string | null>(null)
  const [scrollTo, setScrollTo] = useState<{ id: string | null; signal: number }>({ id: null, signal: 0 })
  const writesRef = useRef<{ variantId: number; delta: number }[][]>([])
  const feedRef = useRef(feed)
  feedRef.current = feed
  useFixedScreen(!BEFORE)
  window.harness = {
    mode: setMode,
    land: (name) => setFeed((f) => [...f, row(name, '001', 'Common')]),
    feed: () => feedRef.current,
    reset: () => setFeed(batch()),
    multi: (n, quantity = 1) =>
      setFeed(
        Array.from({ length: n }, (_, i) => {
          const r = row(`Lightning Energy ${i + 1}`, String(4 + i).padStart(3, '0'), 'Common')
          return {
            ...r,
            quantity,
            variantId: null,
            variants: [
              { variantId: 900 + i * 2, kind: 'normal', displayName: 'Normal', isPrimary: true, tier: 'standard', ownedQuantity: 0 },
              { variantId: 901 + i * 2, kind: 'reverse', displayName: 'Reverse Holofoil', isPrimary: false, tier: 'standard', ownedQuantity: 0 },
            ],
          }
        }),
      ),
    writes: () => writesRef.current,
    open: () => {
      const choice = (cardId: string, setId: string, setName: string, number: string, name: string) => ({
        cardId, name, number, setId, setName, rarity: 'Common', images: { low: art(60, cardId), high: art(60, cardId) },
        distance: null, confidence: null, similarity: 0.8, from: 'read' as const,
      })
      const alternates = [
        choice('mee-004', 'mee', 'Mega Evolution Energy', '004', 'Lightning Energy'),
        choice('mee-012', 'mee', 'Mega Evolution Energy', '012', 'Basic Lightning Energy'),
        choice('sve-004', 'sve', 'Scarlet & Violet Energy', '004', 'Lightning Energy'),
        choice('sve-012', 'sve', 'Scarlet & Violet Energy', '012', 'Lightning Energy'),
      ]
      const r = row('Lightning Energy', '000', 'Common')
      setFeed([
        { ...r, cardId: null, matched: false, setName: '', setId: '', number: '', variantId: null, variants: [], alternates, open: { kind: 'energy-type', label: 'Lightning Energy' } },
        ...batch().slice(0, 3),
      ])
    },
  }
  // Scan.tsx doCommit, minus the network: the same gate, the same fold, the
  // toast counting cards (commit.ts writeCommit `cards`).
  const add = () => {
    const gate = commitGate(feedRef.current, true)
    if (gate.pickPrintings) {
      const id = gate.firstRowId ?? null
      if (id) setScrollTo((x) => ({ id, signal: x.signal + 1 }))
      return
    }
    const rows = feedRef.current.filter((e) => e.cardId && e.variantId != null)
    const items = foldCommitLines(rows.map((e) => ({ variantId: e.variantId!, delta: e.quantity })))
    writesRef.current.push(items)
    const cards = items.reduce((n, l) => n + l.delta, 0)
    setToast(`Added ${cards} card${cards === 1 ? '' : 's'} to your collection.`)
    setFeed([])
  }
  const pickCount = printingsToPick(feed).length
  const remove = useCallback((id: string) => {
    if (BEFORE) setFeed((prev) => prev.filter((e) => e.id !== id))
    else removeWithUndo(feedRef.current, id, setFeed)
  }, [])
  const changeQuantity = useCallback(
    (id: string, quantity: number) => {
      if (quantity <= 0) return remove(id)
      setFeed((prev) => prev.map((e) => (e.id === id ? { ...e, quantity } : e)))
    },
    [remove],
  )
  const changeVariant = useCallback((id: string, variantId: number) => {
    setFeed((prev) => prev.map((e) => (e.id === id ? { ...e, variantId, printingPicked: true } : e)))
  }, [])
  const binView = useMemo(() => [...feed].reverse(), [feed])
  const total = feedTotals(feed).cards
  const noop = () => {}
  const common = {
    onQuantityChange: changeQuantity,
    onVariantChange: changeVariant,
    onCorrect: noop,
    onRemove: remove,
    onReport: async () => {},
    onOpenDetail: noop,
    registerThumbNode: noop,
  }

  return (
    <div
      className="fixed bottom-0 right-0 flex flex-col overflow-hidden bg-surface-primary"
      style={{ top: 'var(--app-header-h, 64px)', left: 'var(--app-sidebar-w, 0px)' }}
    >
      <div className="flex h-[46px] shrink-0 items-center gap-[8px] border-b border-divider-subtle bg-surface-secondary px-[14px]" data-title-bar>
        <Icon name="camera" size={18} className="text-action-primary" />
        <span className="text-[14px] font-bold text-text-primary">Scan</span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {mode === 'scan' ? (
          <>
            <div className="flex min-h-[180px] flex-[3] flex-col overflow-hidden" data-camera>
              <div className="relative min-h-0 flex-1 bg-black" />
              <div className="flex h-[44px] shrink-0 items-center gap-[8px] border-b border-divider-subtle bg-surface-secondary px-[12px]">
                <span className="text-[12px] text-text-muted">capture bar</span>
              </div>
            </div>
            <div className="flex min-h-[140px] flex-[2] flex-col overflow-hidden border-t border-divider-subtle">
              <VerifyFeed entries={binView} sort={{ key: 'scan', dir: 'desc' }} followTop title="Cards" {...common} />
            </div>
            <PrimaryActionBar label={`Verify (${total})`} icon="check" count={total} onClick={() => setMode('verify')} />
          </>
        ) : (
          <>
            <div className="flex h-[46px] shrink-0 items-center gap-[10px] border-b border-divider-subtle bg-surface-secondary px-[10px]" data-verify-bar>
              <button type="button" onClick={() => setMode('scan')} className="flex h-[32px] items-center gap-[4px] rounded-full px-[10px] text-[13px] font-semibold text-text-body">
                <Icon name="chevron-left" size={16} /> Scan more
              </button>
            </div>
            <VerifyFeed entries={feed} sort={{ key: 'scan', dir: 'asc' }} onSortChange={noop} title="Verify" clearFab={total === 0} scrollToId={scrollTo.id} scrollSignal={scrollTo.signal} {...common} />
            <PrimaryActionBar
              label={pickCount > 0 ? `Pick printings for ${pickCount} card${pickCount === 1 ? '' : 's'}` : `Add ${total} card${total === 1 ? '' : 's'}`}
              icon={pickCount > 0 ? 'check' : 'plus'}
              count={Math.max(total, pickCount)}
              softDisabled={pickCount > 0}
              onClick={add}
            />
            {toast && <div data-toast className="p-2 text-[13px]">{toast}</div>}
          </>
        )}
      </div>
    </div>
  )
}

function Shell() {
  // AppShell's document: the fixed header, the `min-h-screen` shell, `main`
  // and `.app-content`, and the offsets it publishes (AppShell.tsx).
  return (
    <div className="app-shell min-h-screen bg-surface-primary">
      <header className="app-header fixed left-0 right-0 top-0 z-(--z-chrome) border-b border-border-default bg-surface-secondary">
        <div className="flex h-[64px] items-center px-4 text-[15px] font-bold text-text-primary">DeckPal</div>
      </header>
      <main id="main" className="app-main">
        <div className="app-content pt-16">
          <Screen />
        </div>
      </main>
      <style>{`:root{--app-header-h:64px;--app-sidebar-w:0px}.app-content{padding-top:calc(64px + env(safe-area-inset-top))}`}</style>
      <PwaUi />
      <DeckeButton hidden={false} onOpen={() => {}} onWarm={() => {}} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Shell />)
// main.tsx parks every route render on scrollY 1 (Safari 26, issue #40).
requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: 1, left: 0 })))
