// The scan step's layout on a phone (2026-12-05, WI-3: "the camera fills the
// phone's width"; 2026-12-06: "the top of the scanner camera pane is getting
// put behind the top bar of the app", with Verify cut off at the bottom of the
// screen; the same day the list under the camera became the TRAY, one row of
// thumbnails, coords.ts SCAN_TRAY_PX).
//
// Mounts the real /scan route (scanLayoutFixture.tsx: AppShell's header with
// its safe-area padding, Deck-E's launcher, three rows in the tray so the
// Verify bar shows: ?seed=3) under Chromium's fake camera fed from a file, once with a
// PORTRAIT 1080×1920 stream and once with a LANDSCAPE 1920×1080 one (what an
// iPhone may deliver; the frame draws the canonical square's reticle, so the
// screenshots show where the engine's target really is). Sizes are the
// visible viewports of iPhone Safari (428×781/833/845, 390×664/700, plus the
// full 390×844 and 428×926) and the Home Screen app / Safari 26 edge-to-edge
// page (428×926 and 390×844 with a 47 px status-bar inset on top and a 34 px
// home indicator below), and a 1280×800 desktop. It asserts, on every phone:
//   - the camera box's top is at or below the header's bottom,
//   - the whole reticle (from the stream's real videoWidth/Height through
//     coords.ts canonicalSquareMap, as QuadOverlay draws it) is inside the box
//     with RETICLE_CLEAR_PX to spare, and so below the header,
//   - the Verify bar is wholly inside window.visualViewport, and the button's
//     middle is the button (nothing laid over it, Deck-E included),
//   - the tray is SCAN_TRAY_PX tall and wholly on screen,
//   - the camera is as wide as the reticle allows (bars only when needed),
//     and no side bars where the column is tall enough for the square,
//   - the box does not change when the first row lands (cards=0 vs 3),
//   - the status pill is not clipped.
// Desktop: the old flex split.
//
//   pnpm exec tsx tests/browser/scanLayout.mts
//   SCAN_LAYOUT_BEFORE=1 ...   measure and screenshot only, no assertions
//
// Screenshots and a JSON of every measurement go to .cache/scan-layout (or
// $TEST_ARTIFACT_DIR/scan-layout).
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, type Browser } from 'playwright'
import tailwindcss from '../../apps/web/node_modules/@tailwindcss/vite/dist/index.mjs'
import { createServer } from '../../apps/web/node_modules/vite/dist/node/index.js'
import { canonicalSquareMap, cameraBox, RETICLE_CLEAR_PX, RETICLE_SPAN_FRAC, SCAN_TRAY_PX } from '../../apps/web/src/scan/ui/coords'
import { CANONICAL_SIZE, reticleForAspect } from '../../apps/web/src/scan/engine/frame'

const root = process.cwd()
const BEFORE = process.env.SCAN_LAYOUT_BEFORE === '1'
const outputDir = path.join(process.env.TEST_ARTIFACT_DIR ? path.join(process.env.TEST_ARTIFACT_DIR, 'scan-layout') : path.join(root, '.cache/scan-layout'), BEFORE ? 'before' : 'after')
await mkdir(outputDir, { recursive: true })
const fixture = path.join(root, 'tests/browser/scanLayoutFixture.tsx')
let printingsOk = false
/** After `/__cards-404`, a card's details are not found (the details sheet shows its error state). */
let cardsGone = false
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Scan layout</title><div id="root"></div><script type="module" src="/@fs/${fixture}"></script>`
const server = await createServer({
  root: path.join(root, 'apps/web'), configFile: false, appType: 'custom', logLevel: 'error',
  define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '""' },
  // hmr.overlay off: the engine's model assets (public/scan-assets) do not load
  // under this bare server, which does not touch the layout being measured.
  server: { host: '127.0.0.1', port: 0, hmr: { overlay: false } }, optimizeDeps: { entries: [fixture] },
  resolve: { alias: {
    react: path.join(root, 'apps/web/node_modules/react'), 'react-dom': path.join(root, 'apps/web/node_modules/react-dom'),
    'virtual:pwa-register': path.join(root, 'tests/browser/pwaRegisterStub.ts'),
    '@tanstack/react-query': path.join(root, 'apps/web/node_modules/@tanstack/react-query'),
    '@tanstack/react-router': path.join(root, 'apps/web/node_modules/@tanstack/react-router'),
  } },
  plugins: [tailwindcss(), { name: 'fixture-html', configureServer(vite) { vite.middlewares.use((req, res, next) => {
    if (req.url === '/' || req.url?.startsWith('/?')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return }
    // A seeded row's printings (2026-12-06): two standard printings for every
    // card, except sv1-2, which fails until `/__printings-ok` is hit (the retry).
    const cardMatch = /^(?:\/deckpal)?\/api\/cards\/([^/?]+)/.exec(req.url ?? '')
    if (req.url === '/__printings-ok') { printingsOk = true; res.writeHead(204); res.end(); return }
    if (req.url === '/__cards-404' || req.url === '/__cards-ok') { cardsGone = req.url === '/__cards-404'; res.writeHead(204); res.end(); return }
    if (cardMatch && cardsGone) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); return }
    if (cardMatch) {
      if (cardMatch[1] === 'sv1-2' && !printingsOk) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{}'); return }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ variants: [
        { variantId: 1, displayName: 'Normal', isPrimary: true, kind: 'normal', tier: 'standard', quantity: 0 },
        { variantId: 2, displayName: 'Reverse Holofoil', isPrimary: false, kind: 'reverse', tier: 'standard', quantity: 0 },
      ] }))
      return
    }
    // No account: every API call is a 401, as for a signed-out reader. Nothing leaves this machine.
    if (/^(\/deckpal)?\/api\//.test(req.url ?? '')) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{}'); return }
    next()
  }) } }],
})
await server.listen()
const url = server.resolvedUrls!.local[0]!

/**
 * A two-frame Y4M for Chromium's `--use-file-for-fake-video-capture`: a dark
 * frame with the canonical square (the stream's centre square) outlined grey and
 * the reticle inside it outlined white, so a screenshot shows the engine's
 * target wherever the layout puts it.
 */
async function streamFile(w: number, h: number): Promise<string> {
  const y = new Uint8Array(w * h).fill(40)
  const side = Math.min(w, h)
  const sx = (w - side) / 2
  const sy = (h - side) / 2
  const rect = (x0: number, y0: number, x1: number, y1: number, t: number, v: number) => {
    for (let yy = Math.max(0, Math.round(y0)); yy < Math.min(h, Math.round(y1)); yy++)
      for (let xx = Math.max(0, Math.round(x0)); xx < Math.min(w, Math.round(x1)); xx++)
        if (xx < x0 + t || xx >= x1 - t || yy < y0 + t || yy >= y1 - t) y[yy * w + xx] = v
  }
  rect(sx, sy, sx + side, sy + side, 6, 110)
  const r = reticleForAspect()
  rect(sx + r.x * side, sy + r.y * side, sx + (r.x + r.w) * side, sy + (r.y + r.h) * side, 10, 235)
  const uv = new Uint8Array((w / 2) * (h / 2)).fill(128)
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, uv, uv])
  const file = path.join(outputDir, `stream-${w}x${h}.y4m`)
  await writeFile(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F30:1 Ip A1:1 C420jpeg\n`), frame, frame]))
  return file
}

interface Size { w: number; h: number; top?: number; bottom?: number; note: string }
const sizes: Size[] = [
  { w: 428, h: 781, note: 'iPhone 13 Pro Max Safari, toolbar showing (the owner)' },
  { w: 428, h: 833, note: 'iPhone 13 Pro Max Safari, compact bar' },
  { w: 428, h: 845, note: 'iPhone 13 Pro Max Safari, toolbar collapsed' },
  { w: 428, h: 926, note: 'iPhone 13 Pro Max, the whole screen, no insets' },
  { w: 428, h: 926, top: 47, bottom: 34, note: 'iPhone 13 Pro Max Home Screen app / Safari 26 edge-to-edge' },
  { w: 390, h: 664, note: 'iPhone 13/14 Safari, toolbar showing' },
  { w: 390, h: 700, note: 'iPhone 13/14 Safari, compact bar' },
  { w: 390, h: 844, note: 'iPhone 13/14, the whole screen, no insets' },
  { w: 390, h: 844, top: 47, bottom: 34, note: 'iPhone 13/14 Home Screen app / Safari 26 edge-to-edge' },
  { w: 1280, h: 800, note: 'desktop' },
]
/** The longest text-only status lines (statusLine.ts, O6). */
const LONG_LINES = [
  '9 scans need you — tap them in the tray',
  'Same card again · kept as a copy',
  'Scanned ✓ Ciphermaniac’s Codebreaking',
  'Got it — Basic Lightning Energy',
]
type Rect = { left: number; top: number; width: number; height: number; bottom: number; right: number }
interface Measure {
  vw: number
  vv: { top: number; height: number; bottom: number }
  header: Rect | null
  wrap: Rect | null
  cam: Rect | null
  stream: { w: number; h: number }
  tray: Rect | null
  trayEmpty: boolean
  bar: Rect | null
  barButton: Rect | null
  barHit: boolean
  fab: Rect | null
  fixedSlot: boolean
  title: boolean
  status: { text: string; clipped: boolean } | null
}

const report: Record<string, unknown> = {}
const failures: string[] = []
const check = (ok: unknown, msg: string) => {
  if (BEFORE) { if (!ok) failures.push(msg); return }
  assert.ok(ok, msg)
}

async function run(browser: Browser, stream: string, s: Size, cards: number): Promise<{ tag: string; m: Measure }> {
  const phone = s.w < 768
  const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone, permissions: ['camera'] })
  const page = await context.newPage()
  if (s.top || s.bottom) {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: s.top ?? 0, topMax: s.top ?? 0, bottom: s.bottom ?? 0, bottomMax: s.bottom ?? 0 } } as never)
  }
  await page.goto(`${url}?seed=${cards}`)
  await page.waitForTimeout(1500) // Vite may re-optimise once on a cold start and reload.
  await page.waitForSelector('[data-scan-camera-wrap]', { timeout: 60_000 })
  await page.waitForFunction(() => (document.querySelector('[data-scan-camera-wrap] video') as HTMLVideoElement | null)?.videoWidth, null, { timeout: 30_000 }).catch(() => {})
  await page.waitForTimeout(1200)
  const m = (await page.evaluate(`(() => {
    const box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height, bottom: b.bottom, right: b.right } }
    const r = (sel) => box(document.querySelector(sel))
    const st = document.querySelector('[data-scan-status-text]')
    const wrap = document.querySelector('[data-scan-camera-wrap]')
    const video = document.querySelector('[data-scan-camera-wrap] video')
    const btn = document.querySelector('[data-fab-bar] button')
    const bb = btn && btn.getBoundingClientRect()
    const hit = bb && document.elementFromPoint(bb.left + bb.width / 2, bb.top + bb.height / 2)
    const vv = window.visualViewport
    return {
      vw: window.innerWidth,
      vv: { top: vv ? vv.offsetTop : 0, height: vv ? vv.height : window.innerHeight, bottom: (vv ? vv.offsetTop + vv.height : window.innerHeight) },
      header: r('[data-fixture-header]'),
      wrap: box(wrap),
      cam: r('[data-scan-camera-view]'),
      stream: { w: video ? video.videoWidth : 0, h: video ? video.videoHeight : 0 },
      tray: r('[data-scan-tray]'),
      trayEmpty: !!document.querySelector('[data-scan-tray-empty]'),
      bar: r('[data-fab-bar]'),
      barButton: box(btn),
      barHit: !!(hit && btn && btn.contains(hit)),
      fab: box(Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === 'Chat with Deck-E') || null),
      fixedSlot: !!(wrap && wrap.style.height),
      title: !!document.querySelector('[data-scan-title-bar]'),
      status: st ? { text: st.textContent, clipped: st.scrollWidth > st.clientWidth + 1 } : null,
    }
  })()`)) as Measure
  const tag = `${s.w}x${s.h}${s.top ? `-inset${s.top}-${s.bottom}` : ''}-${stream}${cards ? '' : '-empty'}`
  const bars = m.cam ? { left: Math.round(m.cam.left), right: Math.round(m.vw - m.cam.right) } : null
  // The reticle exactly as QuadOverlay draws it: the stream's real size through
  // canonicalSquareMap, the reticle in fractions of the canonical square.
  let reticle: { top: number; bottom: number; left: number; right: number } | null = null
  if (m.cam && m.stream.w) {
    const map = canonicalSquareMap(m.cam.width, m.cam.height, m.stream.w, m.stream.h, CANONICAL_SIZE)
    const r = reticleForAspect()
    reticle = {
      top: m.cam.top + map.originY + r.y * CANONICAL_SIZE * map.scale,
      bottom: m.cam.top + map.originY + (r.y + r.h) * CANONICAL_SIZE * map.scale,
      left: m.cam.left + map.originX + r.x * CANONICAL_SIZE * map.scale,
      right: m.cam.left + map.originX + (r.x + r.w) * CANONICAL_SIZE * map.scale,
    }
  }
  const rnd = (o: object | null) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 10) / 10 : v]))
  report[tag] = {
    note: s.note, cards, stream: m.stream, vv: rnd(m.vv), headerBottom: m.header && Math.round(m.header.bottom * 10) / 10, cam: rnd(m.cam), bars,
    reticle: rnd(reticle), tray: m.tray && Math.round(m.tray.height), bar: rnd(m.bar), barHit: m.barHit, fab: rnd(m.fab), title: m.title, status: m.status,
  }
  await page.screenshot({ path: path.join(outputDir, `scan-${tag}.png`) })
  if (phone) {
    const hb = m.header?.bottom ?? 0
    check(m.fixedSlot, `${tag}: the camera has its width-sized slot`)
    check(m.cam, `${tag}: the camera box is measured`)
    check(m.stream.w > 0, `${tag}: the fake stream is playing`)
    if (m.cam) {
      check(m.cam.top >= hb - 0.5, `${tag}: the camera's top (${m.cam.top.toFixed(1)}) is not under the header (bottom ${hb.toFixed(1)})`)
      if (reticle) {
        check(reticle.top >= m.cam.top + RETICLE_CLEAR_PX - 0.6 && reticle.bottom <= m.cam.bottom - RETICLE_CLEAR_PX + 0.6,
          `${tag}: the whole reticle is in the box, top to bottom (reticle ${reticle.top.toFixed(1)}–${reticle.bottom.toFixed(1)}, box ${m.cam.top.toFixed(1)}–${m.cam.bottom.toFixed(1)})`)
        check(reticle.left >= m.cam.left - 0.5 && reticle.right <= m.cam.right + 0.5, `${tag}: the whole reticle is in the box, side to side`)
        check(reticle.top >= hb, `${tag}: the reticle's top (${reticle.top.toFixed(1)}) is below the header (${hb.toFixed(1)})`)
      }
      const widest = Math.min(m.vw, Math.floor((m.cam.height - 2 * RETICLE_CLEAR_PX) / RETICLE_SPAN_FRAC))
      check(m.cam.width >= widest - 1, `${tag}: the camera is as wide as the reticle allows (${Math.round(m.cam.width)} of ${widest})`)
      const slotH = (m.wrap?.height ?? 0) - 44
      if (slotH >= m.vw) check(bars && bars.left <= 1 && bars.right <= 1, `${tag}: no side bars where the square fits (${JSON.stringify(bars)})`)
      check(Math.abs(cameraBox(m.vw, slotH, true).width - m.cam.width) <= 1, `${tag}: the box is cameraBox of its slot`)
    }
    check(m.tray && Math.abs(m.tray.height - SCAN_TRAY_PX) <= 1, `${tag}: the tray is ${SCAN_TRAY_PX}px (${m.tray?.height})`)
    check(m.tray && m.tray.bottom <= m.vv.bottom + 0.5, `${tag}: the tray is on screen`)
    if (!cards) check(m.trayEmpty, `${tag}: an empty tray says what it is for`)
    check(m.tray && m.cam && m.tray.top >= m.cam.bottom - 0.5, `${tag}: the tray is under the camera`)
    if (cards) {
      check(m.bar && m.barButton, `${tag}: the Verify bar is shown`)
      if (m.bar && m.barButton) {
        check(m.bar.top >= m.vv.top - 0.5 && m.bar.bottom <= m.vv.bottom + 0.5, `${tag}: the Verify bar is inside the visible viewport (bar ${m.bar.top.toFixed(1)}–${m.bar.bottom.toFixed(1)}, viewport ${m.vv.top}–${m.vv.bottom})`)
        check(m.barHit, `${tag}: nothing lies over the Verify button`)
        if (m.fab) {
          const b = m.barButton
          const over = Math.max(0, Math.min(b.right, m.fab.right) - Math.max(b.left, m.fab.left)) * Math.max(0, Math.min(b.bottom, m.fab.bottom) - Math.max(b.top, m.fab.top))
          check(over === 0, `${tag}: Deck-E's launcher does not cover Verify (${Math.round(over)} px²)`)
          check(m.fab.bottom <= m.vv.bottom + 0.5, `${tag}: Deck-E's launcher is on screen`)
        }
      }
    }
    if (m.status) check(!m.status.clipped, `${tag}: the status pill is not clipped ("${m.status.text}")`)
    const clipped = (await page.evaluate(`(() => {
      const el = document.querySelector('[data-scan-status-text]')
      if (!el) return ['no pill']
      const was = el.textContent
      const out = []
      for (const t of ${JSON.stringify(LONG_LINES)}) {
        el.textContent = t
        if (el.scrollWidth > el.clientWidth + 1) out.push(t)
      }
      el.textContent = was
      return out
    })()`)) as string[]
    check(clipped.length === 0, `${tag}: status lines clipped: ${clipped.join(' | ')}`)
  } else {
    check(!m.fixedSlot, `${tag}: desktop keeps the flex split`)
    check(m.title, `${tag}: desktop keeps the title row`)
  }
  await context.close()
  return { tag, m }
}

/**
 * The camera box under the LIST, before the tray (main at 1c409b19, #442's
 * measurements): height in px with rows. The tray must beat each of these.
 */
const BEFORE_SEEDED: Record<string, number> = { '428x781': 233, '428x845': 297, '390x664': 116, '390x844': 296, '844x390': 74 }
/** The page's measurements with a tray and the Verify bar showing. */
const measureSeeded = `(() => {
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight
  const bar = document.querySelector('[data-fab-bar]').getBoundingClientRect()
  const btn = document.querySelector('[data-fab-bar] button')
  const bb = btn.getBoundingClientRect()
  const hit = document.elementFromPoint(bb.left + bb.width / 2, bb.top + bb.height / 2)
  const head = document.querySelector('[data-fixture-header]').getBoundingClientRect()
  const cam = document.querySelector('[data-scan-camera-view]') || document.querySelector('[data-scan-camera-wrap]')
  const cb = cam.getBoundingClientRect()
  const tray = document.querySelector('[data-scan-tray]')
  const tb = tray.getBoundingClientRect()
  const thumbs = [...tray.querySelectorAll('[data-tray-id]')].map((e) => { const r = e.getBoundingClientRect(); return { id: e.getAttribute('data-tray-id'), state: e.getAttribute('data-tray-state'), kind: e.getAttribute('data-tray-kind'), left: r.left, top: r.top, width: r.width, height: r.height } })
  return { vh, vw: window.innerWidth, barTop: bar.top, barBottom: bar.bottom, btnBottom: bb.bottom, tappable: !!hit && (hit === btn || btn.contains(hit)), label: btn.textContent, headerBottom: head.bottom, camTop: cb.top, camLeft: cb.left, camW: cb.width, camH: cb.height, trayTop: tb.top, trayBottom: tb.bottom, trayLeft: tb.left, camRight: cb.right, trayH: tb.height, trayScrollH: tray.scrollHeight, trayClientH: tray.clientHeight, thumbs }
})()`
interface Seeded {
  vh: number; vw: number; barTop: number; barBottom: number; btnBottom: number; tappable: boolean; label: string; headerBottom: number
  camTop: number; camLeft: number; camW: number; camH: number; trayTop: number; trayBottom: number; trayLeft: number; camRight: number; trayH: number; trayScrollH: number; trayClientH: number
  thumbs: { id: string; state: string; kind: string; left: number; top: number; width: number; height: number }[]
}
/** The invariants every seeded page keeps: the Verify bar, the header, the reticle, and a one-row tray. */
function assertSeeded(tag: string, m: Seeded) {
  assert.ok(m.barBottom <= m.vh + 0.5, `${tag}: the Verify bar is inside the viewport (bottom ${m.barBottom} of ${m.vh})`)
  assert.ok(m.tappable, `${tag}: a tap on "${m.label}" lands on the button`)
  assert.ok(m.camTop >= m.headerBottom - 0.5, `${tag}: the camera starts below the header (${m.camTop} vs ${m.headerBottom})`)
  assert.ok(m.camW * RETICLE_SPAN_FRAC + 2 * RETICLE_CLEAR_PX <= m.camH + 1, `${tag}: the whole reticle is on screen`)
  assert.ok(m.trayBottom <= m.barTop + 0.5, `${tag}: the tray sits above the Verify bar`)
  if (m.vw > m.vh) {
    // SIDEWAYS: the tray is a panel beside the camera; the camera has the
    // column's height, under no title row.
    assert.ok(m.trayLeft >= m.camRight - 0.5, `${tag}: sideways, the tray is beside the camera, not under it`)
    assert.ok(m.camH >= m.barTop - m.headerBottom - 44 - 1, `${tag}: sideways, the camera has the column's height (${Math.round(m.camH)})`)
    // THE PANEL IS FILLED (review of #447): the thumbnails wrap into a grid
    // from its top, newest first in reading order, the tray as tall as the
    // panel, every thumbnail a 44 px tap target or more.
    assert.ok(m.trayH >= m.barTop - m.headerBottom - 1.5, `${tag}: sideways, the tray fills the panel's height (${Math.round(m.trayH)})`)
    const rows = new Set(m.thumbs.map((t) => Math.round(t.top)))
    assert.ok(rows.size >= 2, `${tag}: sideways, the thumbnails wrap into rows (${rows.size})`)
    assert.ok(m.thumbs[0]!.top - m.trayTop <= 20, `${tag}: sideways, the grid starts at the panel's top (${Math.round(m.thumbs[0]!.top - m.trayTop)})`)
    const reading = [...m.thumbs].sort((a, b) => Math.round(a.top) - Math.round(b.top) || a.left - b.left).map((t) => t.id)
    assert.deepEqual(reading, m.thumbs.map((t) => t.id), `${tag}: sideways, reading order is newest to oldest`)
    for (const t of m.thumbs) {
      assert.ok(t.width >= 44 && t.height >= 44, `${tag}: thumbnail ${t.id} is a 44 px tap target`)
      assert.ok(t.left >= m.trayLeft && t.left + t.width <= m.vw + 0.5, `${tag}: thumbnail ${t.id} is whole across the panel`)
    }
    return
  } else {
    assert.ok(m.camLeft <= 1 && m.camW >= m.vw - 1, `${tag}: the camera spans the column (${Math.round(m.camW)} of ${m.vw})`)
    assert.ok(m.trayTop >= m.camTop + m.camH - 0.5, `${tag}: the tray is under the camera, not over it`)
    // NO BAND between the capture bar and the strip (review of #447).
    assert.ok(m.trayTop - (m.camTop + m.camH + 44) <= 1.5, `${tag}: the tray sits right under the capture bar (gap ${Math.round(m.trayTop - (m.camTop + m.camH + 44))})`)
  }
  assert.ok(Math.abs(m.trayH - SCAN_TRAY_PX) <= 1, `${tag}: the tray is ${SCAN_TRAY_PX}px (${m.trayH})`)
  // ONE ROW: every thumbnail on the same line, nothing to scroll vertically.
  const tops = new Set(m.thumbs.map((t) => Math.round(t.top)))
  assert.equal(tops.size, 1, `${tag}: the tray is one row (tops ${[...tops].join(',')})`)
  assert.ok(m.trayScrollH <= m.trayClientH + 1, `${tag}: the tray does not scroll vertically`)
  for (const t of m.thumbs) assert.ok(t.top >= m.trayTop && t.top + t.height <= m.trayBottom + 0.5, `${tag}: thumbnail ${t.id} is whole inside the tray`)
}
try {
  for (const [name, w, h] of [['portrait', 1080, 1920], ['landscape', 1920, 1080]] as const) {
    const file = await streamFile(w, h)
    const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${file}`] })
    try {
      for (const s of sizes) {
        const full = await run(browser, name, s, 3)
        // The camera does not move when the first row (and the Verify bar) lands.
        if (name === 'portrait' && s.w < 768) {
          const empty = await run(browser, name, s, 0)
          check(full.m.cam && empty.m.cam && Math.abs(full.m.cam.width - empty.m.cam.width) <= 1 && Math.abs(full.m.cam.height - empty.m.cam.height) <= 1,
            `${full.tag}: the camera box is the same with and without rows (${empty.m.cam?.width}x${empty.m.cam?.height} vs ${full.m.cam?.width}x${full.m.cam?.height})`)
        }
      }
    } finally {
      await browser.close()
    }
  }
  // THE VERIFY BAR WITH A BATCH IN THE TRAY (2026-12-06). The owner could not
  // commit a big scan: "Verify (N)" sat under the bottom of the screen. With rows
  // seeded, at the visible sizes of an iPhone in Safari (and one turned
  // sideways), assert that the bar is inside the viewport and that a tap at its
  // centre lands on its button, that the camera starts at or below the app
  // header, that the reticle stays whole, and that the tray is one row of
  // SCAN_TRAY_PX by the bar.
  const seededSizes = [{ w: 428, h: 781 }, { w: 428, h: 845 }, { w: 390, h: 664 }, { w: 390, h: 844 }, { w: 844, h: 390 }]
  const browser2 = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  try {
    for (const s of seededSizes) {
      const context = await browser2.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] })
      const page = await context.newPage()
      // The empty tray at the same size and scale, for the record.
      await page.goto(url)
      await page.waitForTimeout(1500)
      await page.waitForSelector('[data-scan-tray-empty]', { timeout: 60_000 })
      await page.waitForTimeout(1200)
      await page.screenshot({ path: path.join(outputDir, `scan-empty-${s.w}x${s.h}-dsf2.png`) })
      const emptyCamH = await page.locator('[data-scan-camera-view]').evaluate((e) => e.getBoundingClientRect().height)
      await page.goto(`${url}?seed=12`)
      await page.waitForTimeout(1500)
      await page.waitForSelector('[data-fab-bar] button', { timeout: 60_000 })
      await page.waitForTimeout(1500)
      const m = (await page.evaluate(measureSeeded)) as Seeded
      const tag = `seeded-${s.w}x${s.h}`
      report[tag] = { ...m, thumbs: m.thumbs.length }
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}.png`) })
      assertSeeded(tag, m)
      assert.equal(m.thumbs.length, 12, `${tag}: twelve thumbnails`)
      assert.ok(Math.abs(m.camH - emptyCamH) <= 1, `${tag}: the camera is the same size with and without scans (${emptyCamH} vs ${m.camH})`)
      assert.ok(m.camH >= BEFORE_SEEDED[`${s.w}x${s.h}`]!, `${tag}: the camera is bigger than under the list (${Math.round(m.camH)} vs ${BEFORE_SEEDED[`${s.w}x${s.h}`]})`)
      ;(report[tag] as Record<string, unknown>).camBox = `${Math.round(m.camW)}x${Math.round(m.camH)}`
      // EVERY NAMED ROW GETS ITS PRINTINGS (2026-12-06, PR #443). The seeded rows
      // land with no printings, as a row the printed-number ladder corrected used
      // to stay; each must load them (no thumbnail left "processing"), and the one
      // whose load fails must say so in its sheet and offer a retry that works.
      if (s.w === 428 && s.h === 845) {
        await page.waitForFunction(() => document.querySelectorAll('[data-tray-state="needs-printing"]').length === 12, null, { timeout: 15_000 })
        const failedId = 'seed-1' // sv1-2: its printings fail until /__printings-ok
        await page.locator(`[data-tray-id="${failedId}"] button`).tap()
        await page.waitForSelector('[data-scan-tray-sheet] [data-printing="failed"]', { timeout: 10_000 })
        await page.screenshot({ path: path.join(outputDir, 'scan-sheet-printings-failed.png') })
        await page.request.get(`${url}__printings-ok`)
        await page.locator('[data-scan-tray-sheet] [data-printing="failed"] button').tap()
        await page.waitForSelector('[data-scan-tray-sheet] [data-printing="needs-pick"] select', { timeout: 15_000 })
        // Picking the printing in the sheet is what turns the thumbnail done.
        await page.locator('[data-scan-tray-sheet] [data-printing="needs-pick"] select').selectOption('2')
        await page.waitForSelector(`[data-tray-id="${failedId}"][data-tray-state="done"]`, { timeout: 5_000 })
        ;(report[tag] as Record<string, unknown>).printings = 'all 12 rows loaded their printings; the failed one recovered on Retry in its sheet and turned done on a pick'
      }
      await context.close()
    }

    // A TRAY IN EVERY STATE (`?tray=mixed`): two captures waiting their turn, two
    // being identified, done rows, a row that needs the reader, two that need a
    // printing, an open family, and a "same card again". Each badge is drawn;
    // the newest is at the left; queued is calm (not red or amber); a tap on a row
    // opens its sheet, and a tap on a capture still being worked on does not.
    for (const s of seededSizes) {
      const context = await browser2.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] })
      const page = await context.newPage()
      await page.goto(`${url}?tray=mixed`)
      await page.waitForTimeout(1500)
      await page.waitForSelector('[data-scan-tray] [data-tray-id]', { timeout: 60_000 })
      await page.waitForTimeout(1500)
      const m = (await page.evaluate(measureSeeded)) as Seeded
      const tag = `mixed-${s.w}x${s.h}`
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}.png`) })
      assertSeeded(tag, m)
      assert.equal(m.thumbs.length, 12, `${tag}: twelve thumbnails`)
      // Newest at the left: the fixture's captures are newest, q-1 the very newest.
      const order = m.thumbs.map((t) => t.id)
      assert.deepEqual(order.slice(0, 5), ['q-1', 'q-0', 'p-1', 'p-0', 'd-0'], `${tag}: newest at the left (${order.join(',')})`)
      if (s.w < s.h) for (let i = 1; i < m.thumbs.length; i++) assert.ok(m.thumbs[i]!.left > m.thumbs[i - 1]!.left, `${tag}: left to right is newest to oldest`)
      // THE PILL STAYS IN THE PICTURE (review of #447): on a narrow box (sideways)
      // it wraps inside it, and covers neither edge nor the report button.
      const pill = (await page.evaluate(`(() => {
        const r = (e) => e && (({ left, right, top, bottom }) => ({ left, right, top, bottom }))(e.getBoundingClientRect())
        return { pill: r(document.querySelector('[data-scan-status]')), cam: r(document.querySelector('[data-scan-camera-view]')), report: r(document.querySelector('[data-scan-report-camera]')) }
      })()`)) as Record<'pill' | 'cam' | 'report', { left: number; right: number; top: number; bottom: number } | null>
      if (pill.pill && pill.cam) {
        assert.ok(pill.pill.left >= pill.cam.left - 0.5 && pill.pill.right <= pill.cam.right + 0.5, `${tag}: the status pill is inside the camera (${JSON.stringify(pill)})`)
        if (pill.report) {
          const a = pill.pill, b = pill.report
          assert.ok(!(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom), `${tag}: the status pill does not cover the report button`)
        }
      }
      const badges = (await page.evaluate(`(() => {
        const out = {}
        for (const b of document.querySelectorAll('[data-tray-badge]')) {
          const st = getComputedStyle(b)
          const r = b.getBoundingClientRect()
          const k = b.getAttribute('data-tray-badge')
          out[k] = out[k] || { count: 0, bg: st.backgroundColor, w: r.width, h: r.height, hasGlyph: !!b.querySelector('svg, span') }
          out[k].count++
        }
        out.repeat = document.querySelectorAll('[data-tray-repeat]').length
        return out
      })()`)) as Record<string, { count: number; bg: string; w: number; h: number; hasGlyph: boolean }> & { repeat: number }
      report[tag] = { ...m, thumbs: order, badges }
      for (const [state, n] of [['queued', 2], ['processing', 2], ['done', 4], ['needs-you', 1], ['needs-printing', 3]] as const) {
        assert.equal(badges[state]?.count, n, `${tag}: ${n} "${state}" badge(s) (${JSON.stringify(badges[state])})`)
        assert.ok(badges[state]!.w >= 20 && badges[state]!.hasGlyph, `${tag}: the "${state}" badge is legible`)
      }
      assert.equal(badges.repeat, 1, `${tag}: the "same card again" badge`)
      // NO TWO BADGES OVERLAP, a neighbour's state badge included.
      const clash = await page.evaluate(() => {
        const rs = Array.from(document.querySelectorAll('[data-tray-badge], [data-tray-repeat]')).map((e) => e.getBoundingClientRect())
        for (let i = 0; i < rs.length; i++)
          for (let j = i + 1; j < rs.length; j++) {
            const a = rs[i]!, b = rs[j]!
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) return [i, j]
          }
        return null
      })
      assert.equal(clash, null, `${tag}: tray badges overlap (${JSON.stringify(clash)})`)
      // QUEUED IS CALM: a grey, never red or amber. Low saturation is the test.
      const [r, g, b] = (badges.queued!.bg.match(/[\d.]+/g) ?? []).map(Number)
      const max = Math.max(r!, g!, b!), min = Math.min(r!, g!, b!)
      assert.ok(max - min <= 40, `${tag}: the queued badge is neutral, not a warning colour (${badges.queued!.bg})`)
      assert.notEqual(badges.queued!.bg, badges['needs-you']!.bg, `${tag}: queued and needs-you differ`)
      assert.notEqual(badges.done!.bg, badges['needs-you']!.bg, `${tag}: confident and needs-you differ`)
      // A capture still being worked on is not a button.
      assert.equal(await page.locator('[data-tray-id="q-1"] button').count(), 0, `${tag}: a queued capture has nothing to open`)
      // The rest of the row, scrolled into view, so every badge is on record.
      await page.locator('[data-scan-tray]').evaluate((el) => {
        const from = el.querySelector<HTMLElement>('[data-tray-id="n-0"]')
        if (el.getAttribute('data-scan-tray-layout') === 'grid') el.scrollTop = from ? from.offsetTop - 14 : el.scrollHeight
        else el.scrollLeft = from ? from.offsetLeft - 14 : el.scrollWidth
      })
      await page.waitForTimeout(300)
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}-tray-scrolled.png`) })
      await page.locator('[data-scan-tray]').evaluate((el) => { el.scrollLeft = 0; el.scrollTop = 0 })
      await page.waitForTimeout(200)
      // A TAP OPENS THE SHEET, with the row's editing in it.
      await page.locator('[data-tray-id="n-0"] button').tap()
      await page.waitForSelector('[data-scan-tray-sheet] [data-entry-state="needs-input"]', { timeout: 10_000 })
      await page.waitForTimeout(400)
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}-sheet-needs-you.png`) })
      // Its picker opens in the sheet.
      await page.locator('[data-scan-tray-sheet] button', { hasText: 'pick a match' }).tap()
      await page.waitForTimeout(400)
      const pk = await page.locator('[data-scan-tray-sheet] [data-picker]').boundingBox()
      assert.ok(pk, `${tag}: the picker opened`)
      const vh = page.viewportSize()!.height
      assert.ok(pk!.y >= 0 && pk!.y + Math.min(pk!.height, 120) <= vh, `${tag}: the picker is scrolled into view (top ${Math.round(pk!.y)}, viewport ${vh})`)
      // Its heading is clear of the sheet's header (sideways the picker is taller than the body).
      const bodyTop = await page.locator('[data-scan-tray-sheet] [data-picker]').evaluate((el) => (el.parentElement!.closest('.overflow-y-auto') as HTMLElement).getBoundingClientRect().top)
      assert.ok(pk!.y >= bodyTop + 4, `${tag}: the picker's heading is below the sheet's header (picker ${Math.round(pk!.y)}, body ${Math.round(bodyTop)})`)
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}-sheet-picker.png`) })
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-scan-tray-sheet]', { state: 'detached', timeout: 5_000 })
      // A printing to pick, in the sheet.
      await page.locator('[data-tray-id="pp-0"] button').tap()
      await page.waitForSelector('[data-scan-tray-sheet] [data-printing="needs-pick"] select', { timeout: 10_000 })
      await page.waitForTimeout(400)
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}-sheet-printing.png`) })
      ;(report[tag] as Record<string, unknown>).sheet = 'opens on a tap; needs-you shows its picker, needs-printing its select'
      // ESCAPE CLOSES ONLY THE TOP SHEET (review of #447): card details opened
      // from a row's sheet close on Escape and leave the row's sheet open.
      if (s.w === 428 && s.h === 845) {
        await page.keyboard.press('Escape')
        await page.waitForSelector('[data-scan-tray-sheet]', { state: 'detached', timeout: 5_000 })
        await page.locator('[data-tray-id="d-0"] button').tap()
        await page.waitForSelector('[data-scan-tray-sheet] img', { timeout: 10_000 })
        await page.waitForTimeout(400)
        await page.request.get(`${url}__cards-404`)
        await page.locator('[data-scan-tray-sheet] img').first().click()
        await page.waitForFunction(() => document.querySelectorAll('[role="dialog"][aria-modal="true"]').length === 2, null, { timeout: 10_000 })
        await page.waitForTimeout(400)
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => document.querySelectorAll('[role="dialog"][aria-modal="true"]').length === 1, null, { timeout: 5_000 })
        await page.waitForTimeout(400)
        check((await page.locator('[data-scan-tray-sheet]').count()) === 1, `${tag}: Escape on card details leaves the row's sheet open`)
        await page.keyboard.press('Escape')
        await page.waitForSelector('[data-scan-tray-sheet]', { state: 'detached', timeout: 5_000 })
        await page.request.get(`${url}__cards-ok`)
        ;(report[tag] as Record<string, unknown>).escape = 'closes the top sheet only'
      }
      await context.close()
    }
  } finally {
    await browser2.close()
  }
  // WHEN THE COLUMN IS TOO SHORT FOR THE PORTRAIT LAYOUT (review of #442). A
  // short phone with the status-bar inset, and a phone turned sideways, fall
  // back to the flex split (or a zero slot). Its minimums must give way to the
  // height there is, so Verify stays on screen and the list scrolls inside.
  const tightSizes: Size[] = [
    { w: 390, h: 550, top: 47, bottom: 34, note: 'short portrait page with the Home Screen insets' },
    { w: 844, h: 390, note: 'iPhone 13/14 turned sideways' },
    { w: 926, h: 428, note: 'iPhone 13 Pro Max turned sideways' },
  ]
  const browser3 = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  try {
    for (const s of tightSizes) {
      const context = await browser3.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] })
      const page = await context.newPage()
      if (s.top || s.bottom) {
        const cdp = await context.newCDPSession(page)
        await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: s.top ?? 0, topMax: s.top ?? 0, bottom: s.bottom ?? 0, bottomMax: s.bottom ?? 0 } } as never)
      }
      await page.goto(`${url}?seed=12`)
      await page.waitForTimeout(1500)
      await page.waitForSelector('[data-fab-bar] button', { timeout: 60_000 })
      await page.waitForTimeout(1500)
      const m = (await page.evaluate(`(() => {
        const vv = window.visualViewport
        const top = vv ? vv.offsetTop : 0
        const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight
        const bar = document.querySelector('[data-fab-bar] button').closest('[data-fab-bar]').getBoundingClientRect()
        const btn = document.querySelector('[data-fab-bar] button')
        const bb = btn.getBoundingClientRect()
        const hit = document.elementFromPoint(bb.left + bb.width / 2, bb.top + bb.height / 2)
        const head = document.querySelector('[data-fixture-header]').getBoundingClientRect()
        const cam = document.querySelector('[data-scan-camera-view]')
        const cb = cam ? cam.getBoundingClientRect() : null
        return { top, bottom, barTop: bar.top, barBottom: bar.bottom, tappable: !!hit && btn.contains(hit), headerBottom: head.bottom, cam: cb && { top: cb.top, bottom: cb.bottom, w: cb.width, h: cb.height } }
      })()`)) as { top: number; bottom: number; barTop: number; barBottom: number; tappable: boolean; headerBottom: number; cam: { top: number; bottom: number; w: number; h: number } | null }
      const tag = `tight-${s.w}x${s.h}${s.top ? `-inset${s.top}-${s.bottom}` : ''}`
      report[tag] = { note: s.note, ...m }
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}.png`) })
      check(m.barTop >= m.top - 0.5 && m.barBottom <= m.bottom + 0.5, `${tag}: the Verify bar is inside the visible viewport (${m.barTop}–${m.barBottom} of ${m.top}–${m.bottom})`)
      check(m.tappable, `${tag}: a tap at the Verify button's centre lands on it`)
      if (m.cam && m.cam.h > 0) check(m.cam.top >= m.headerBottom - 0.5, `${tag}: the camera starts below the header (${m.cam.top} vs ${m.headerBottom})`)
      await context.close()
    }
  } finally {
    await browser3.close()
  }
  // THE TRAY HOLDS STILL UNDER A READER LOOKING AT OLDER CARDS (review of
  // #447). Scrolled right, a new capture landing at the left must not slide the
  // thumbnail in view away; at the start, the strip stays at the start so the
  // newest is in view.
  const browser4 = await chromium.launch()
  try {
    const context = await browser4.newContext({ viewport: { width: 390, height: 300 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    await page.goto(`${url}?tray=alone`)
    await page.waitForTimeout(1500)
    await page.waitForSelector('[data-scan-tray] [data-tray-id="t-10"]', { timeout: 60_000 })
    const leftOf = (id: string) => page.locator(`[data-tray-id="${id}"]`).evaluate((e) => e.getBoundingClientRect().left)
    await page.locator('[data-scan-tray]').evaluate((el) => { el.scrollLeft = (el.querySelector('[data-tray-id="t-10"]') as HTMLElement).offsetLeft - 14 })
    await page.waitForTimeout(200)
    const before = await leftOf('t-10')
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => (window as unknown as { __trayPush: () => void }).__trayPush())
      await page.waitForTimeout(80)
    }
    await page.waitForTimeout(400)
    const after = await leftOf('t-10')
    check(Math.abs(after - before) <= 1, `tray: scrolled to older thumbnails, new captures leave the one in view where it is (${before} → ${after})`)
    await page.locator('[data-scan-tray]').evaluate((el) => { el.scrollLeft = 0 })
    await page.waitForTimeout(200)
    await page.evaluate(() => (window as unknown as { __trayPush: () => void }).__trayPush())
    await page.waitForTimeout(400)
    const sl = await page.locator('[data-scan-tray]').evaluate((el) => el.scrollLeft)
    check(sl === 0, `tray: at the start, a new capture keeps the strip at the start (${sl})`)
    report.trayAnchor = { before, after, startScroll: sl }
    await context.close()
  } finally {
    await browser4.close()
  }
} finally {
  await writeFile(path.join(outputDir, 'layout.json'), JSON.stringify({ report, failures }, null, 2))
  await server.close()
}
console.log(JSON.stringify(report, null, 1))
if (BEFORE) {
  console.log(`scan layout (measure only): ${failures.length} check(s) would fail`)
  for (const f of failures) console.log(`  FAIL ${f}`)
} else console.log('scan layout: all checks passed')
console.log(`screenshots + report: ${outputDir}`)
