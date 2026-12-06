// A camera-free /scan Verify list for the picker's catalogue search
// (scanPickerSearch.mts, WI-9 of the 2026-12-05 round): the real VerifyFeed,
// rows, AlternatesPopover and action bar, inside AppShell's document (the
// fixed header over `.app-content`, the scanner's own fixed screen), over the
// session's three energies whose right card was not offered (F17-F19). No
// camera, no engine, nothing signed in: the catalogue search is the only
// request, answered by the harness's dev server.
//
// A pick goes through the same two steps Scan.tsx's `correctEntry` takes: the
// row becomes the card (`feed.resolveRow`), then its printings load (here, two
// standard ones, nothing picked: the Add bar asks for the printing).
import React, { useCallback, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../apps/web/src/theme.css'
import { VerifyFeed } from '../../apps/web/src/scan/ui/VerifyFeed'
import { PrimaryActionBar } from '../../apps/web/src/scan/ui/PrimaryActionBar'
import { Icon } from '../../apps/web/src/components/Icon'
import { feedTotals, printingsToPick, resolveRow, unresolvedCount } from '../../apps/web/src/scan/ui/feed'
import { useFixedScreen } from '../../apps/web/src/lib/fixedScreen'
import type { FeedEntry } from '../../apps/web/src/scan/ui/types'
import type { IdentityState } from '../../apps/web/src/scan/ui/identity'
import type { ScanCandidate, ScanMatch } from '../../apps/web/src/lib/api'
// The app has lib/api loaded long before a picker opens; the picker's search
// imports it lazily (usePickerSearch.ts). Load it here too, so the dev server's
// first compile of it is not timed as the search's debounce.
import '../../apps/web/src/lib/api'

declare global {
  interface Window {
    harness: {
      feed: () => FeedEntry[]
      reset: () => void
    }
  }
}

const art = (hue: number, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" rx="4" fill="hsl(${hue} 55% 45%)"/><text x="31" y="48" font-size="8" fill="white" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`,
  )}`
const cand = (cardId: string, name: string, setId: string, setName: string, number: string, from?: 'read', confidence: number | null = null): ScanCandidate => ({
  cardId, name, setId, setName, number, rarity: 'Common', images: { low: art(number.length * 40, name), high: art(number.length * 40, name) },
  distance: confidence == null ? null : 20, confidence, ...(from ? { from } : {}),
})

// What 12-05 offered for the Grass energy: Reversal Energy on top, other
// energies of the read set, and no Grass.
const OFFERED: ScanCandidate[] = [
  cand('sv03-192', 'Reversal Energy', 'sv03', 'Paldea Evolved', '192', 'read'),
  cand('mee-004', 'Lightning Energy', 'mee', 'Mega Evolution Energy', '004', 'read'),
  cand('sve-002', 'Fire Energy', 'sve', 'Scarlet & Violet Energy', '002', undefined, 0.83),
  cand('sve-005', 'Psychic Energy', 'sve', 'Scarlet & Violet Energy', '005', undefined, 0.81),
]

let seq = 0
function needs(name: string, read: string): FeedEntry {
  seq += 1
  const id = `cap-${seq}`
  return {
    id, cardId: null, matched: false, name, setName: '', setId: null, number: '', rarity: null,
    images: null, capturePreviewUrl: art(seq * 70, name), captureBlob: new Blob(), captureId: id, captureTrackId: null,
    identity: { read: { setCode: read } } as unknown as IdentityState,
    confidence: 0, distance: -1, quantity: 1, variantId: null, variants: [],
    printingPicked: false, detectingPrinting: false, alternates: OFFERED, capturedAt: seq, verified: false,
  }
}
function named(name: string, number: string): FeedEntry {
  seq += 1
  const id = `cap-${seq}`
  return {
    id, cardId: `dr-${number}`, matched: true, name, setName: 'Delta Reign', setId: 'me06', number, rarity: 'Common',
    images: null, capturePreviewUrl: art(seq * 37, name), captureBlob: new Blob(), captureId: id, captureTrackId: null, identity: null,
    confidence: 0.86, distance: 9, quantity: 1, variantId: 700 + seq, printingPicked: true, detectingPrinting: false,
    variants: [{ variantId: 700 + seq, kind: 'normal', displayName: 'Normal', isPrimary: true, tier: 'standard', ownedQuantity: 0 }],
    alternates: [], capturedAt: seq, verified: false,
  }
}
// Six named cards, then the three energies the session could not name: the
// last row's picker hangs below the fold, which is the keyboard's worst case.
const batch = () => [
  named('Nidoran ♀', '054'), named('Nidorino', '057'), named('Zubat', '041'), named('Golbat', '042'), named('Oddish', '012'), named('Gloom', '013'),
  needs('Needs your input', 'MEE 001'), needs('Needs your input', 'MEE 003'), needs('Needs your input', 'MEE 006'),
]

function Screen() {
  const [feed, setFeed] = useState<FeedEntry[]>(batch)
  const feedRef = useRef(feed)
  feedRef.current = feed
  useFixedScreen(true)
  window.harness = { feed: () => feedRef.current, reset: () => setFeed(batch()) }
  // Scan.tsx correctEntry: resolveRow, then loadVariants (two standard printings, none picked).
  const correct = useCallback((id: string, match: ScanMatch) => {
    setFeed((prev) => resolveRow(prev, id, match))
    window.setTimeout(() => {
      setFeed((prev) =>
        prev.map((e) =>
          e.id === id && e.cardId === match.cardId
            ? {
                ...e,
                variants: [
                  { variantId: 9001, kind: 'normal', displayName: 'Normal', isPrimary: true, tier: 'standard', ownedQuantity: 0 },
                  { variantId: 9002, kind: 'reverse', displayName: 'Reverse Holofoil', isPrimary: false, tier: 'standard', ownedQuantity: 0 },
                ],
              }
            : e,
        ),
      )
    }, 50)
  }, [])
  const remove = useCallback((id: string) => setFeed((prev) => prev.filter((e) => e.id !== id)), [])
  const noop = () => {}
  const total = feedTotals(feed).cards
  const pickCount = printingsToPick(feed).length
  const needCount = unresolvedCount(feed)
  return (
    <div className="fixed bottom-0 right-0 flex flex-col overflow-hidden bg-surface-primary" style={{ top: 'var(--app-header-h, 64px)', left: 'var(--app-sidebar-w, 0px)' }}>
      <div className="flex h-[46px] shrink-0 items-center gap-[8px] border-b border-divider-subtle bg-surface-secondary px-[14px]" data-title-bar>
        <Icon name="camera" size={18} className="text-action-primary" />
        <span className="text-[14px] font-bold text-text-primary">Scan</span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <VerifyFeed
          entries={feed}
          sort={{ key: 'scan', dir: 'asc' }}
          onSortChange={noop}
          title="Verify"
          onQuantityChange={noop}
          onVariantChange={(id, variantId) => setFeed((prev) => prev.map((e) => (e.id === id ? { ...e, variantId, printingPicked: true } : e)))}
          onCorrect={correct}
          onRemove={remove}
          onReport={async () => {}}
          onOpenDetail={noop}
          registerThumbNode={noop}
        />
        <PrimaryActionBar
          label={needCount > 0 ? `${needCount} need you` : pickCount > 0 ? `Pick printings for ${pickCount} card${pickCount === 1 ? '' : 's'}` : `Add ${total} cards`}
          icon="check"
          count={total}
          softDisabled={pickCount > 0 || needCount > 0}
          onClick={noop}
        />
      </div>
    </div>
  )
}

function Shell() {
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
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Shell />)
requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: 1, left: 0 })))
