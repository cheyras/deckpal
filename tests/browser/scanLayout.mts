// The scan step's layout on a phone (2026-12-05, WI-3: "the camera fills the
// phone's width"; the follow-up the same day: "always at least 2 full list
// rows"; 2026-12-06: "the top of the scanner camera pane is getting put behind
// the top bar of the app", with Verify cut off at the bottom of the screen).
//
// Mounts the real /scan route (scanLayoutFixture.tsx: AppShell's header with
// its safe-area padding, Deck-E's launcher, three rows in the list so the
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
//   - the list keeps its two-row floor (SCAN_LIST_FLOOR_PX),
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
import { canonicalSquareMap, cameraBox, RETICLE_CLEAR_PX, RETICLE_SPAN_FRAC, SCAN_LIST_FLOOR_PX } from '../../apps/web/src/scan/ui/coords'
import { CANONICAL_SIZE, reticleForAspect } from '../../apps/web/src/scan/engine/frame'

const root = process.cwd()
const BEFORE = process.env.SCAN_LAYOUT_BEFORE === '1'
const outputDir = path.join(process.env.TEST_ARTIFACT_DIR ? path.join(process.env.TEST_ARTIFACT_DIR, 'scan-layout') : path.join(root, '.cache/scan-layout'), BEFORE ? 'before' : 'after')
await mkdir(outputDir, { recursive: true })
const fixture = path.join(root, 'tests/browser/scanLayoutFixture.tsx')
let printingsOk = false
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
  '9 scans need you — they’re in the list below',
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
  list: Rect | null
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
      list: box(wrap && wrap.nextElementSibling),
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
    reticle: rnd(reticle), list: m.list && Math.round(m.list.height), bar: rnd(m.bar), barHit: m.barHit, fab: rnd(m.fab), title: m.title, status: m.status,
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
    check(m.list && m.list.height >= SCAN_LIST_FLOOR_PX - 1, `${tag}: two full list rows fit under the camera (${m.list?.height}px, floor ${SCAN_LIST_FLOOR_PX})`)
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
  // THE VERIFY BAR WITH A BATCH IN THE LIST (2026-12-06). The owner could not
  // commit a big scan: "Verify (N)" sat under the bottom of the screen. With rows
  // seeded, at the visible sizes of an iPhone in Safari, assert that the bar is
  // inside the viewport and that a tap at its centre lands on its button, that the
  // camera starts at or below the app header, and that the reticle stays whole.
  const seededSizes = [{ w: 428, h: 781 }, { w: 428, h: 845 }, { w: 390, h: 664 }, { w: 390, h: 844 }]
  const browser2 = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  try {
    for (const s of seededSizes) {
      const context = await browser2.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] })
      const page = await context.newPage()
      await page.goto(`${url}?seed=12`)
      await page.waitForTimeout(1500)
      await page.waitForSelector('[data-fab-bar] button', { timeout: 60_000 })
      await page.waitForTimeout(1500)
      const m = (await page.evaluate(`(() => {
        const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight
        const bar = document.querySelector('[data-fab-bar]').getBoundingClientRect()
        const btn = document.querySelector('[data-fab-bar] button')
        const bb = btn.getBoundingClientRect()
        const hit = document.elementFromPoint(bb.left + bb.width / 2, bb.top + bb.height / 2)
        const head = document.querySelector('[data-fixture-header]').getBoundingClientRect()
        const cam = document.querySelector('[data-scan-camera-view]') || document.querySelector('[data-scan-camera-wrap]')
        const cb = cam.getBoundingClientRect()
        return { vh, barTop: bar.top, barBottom: bar.bottom, btnBottom: bb.bottom, tappable: !!hit && (hit === btn || btn.contains(hit)), label: btn.textContent, headerBottom: head.bottom, camTop: cb.top, camW: cb.width, camH: cb.height }
      })()`)) as { vh: number; barTop: number; barBottom: number; btnBottom: number; tappable: boolean; label: string; headerBottom: number; camTop: number; camW: number; camH: number }
      const tag = `seeded-${s.w}x${s.h}`
      report[tag] = m
      await page.screenshot({ path: path.join(outputDir, `scan-${tag}.png`) })
      check(m.barBottom <= m.vh + 0.5, `${tag}: the Verify bar is inside the viewport (bottom ${m.barBottom} of ${m.vh})`)
      check(m.tappable, `${tag}: a tap on "${m.label}" lands on the button`)
      check(m.camTop >= m.headerBottom - 0.5, `${tag}: the camera starts below the header (${m.camTop} vs ${m.headerBottom})`)
      check(m.camW * RETICLE_SPAN_FRAC + 2 * RETICLE_CLEAR_PX <= m.camH + 1, `${tag}: the whole reticle is on screen`)
      // EVERY NAMED ROW GETS A PRINTING CONTROL (2026-12-06). The seeded rows land
      // with no printings, as a row the printed-number ladder corrected used to stay;
      // each must load them and show a picker, or say they failed and offer a retry.
      if (s.w === 428 && s.h === 845) {
        await page.locator('[aria-label="Expand the card list to full screen"]').click()
        page.on('request', (r) => { if (r.url().includes('/cards/')) console.log('REQ', r.url()) }); page.on('console', (m) => { if (/card|print/i.test(m.text())) console.log('CONSOLE', m.text().slice(0, 200)) }); await page.waitForFunction(() => document.querySelectorAll('[data-printing="needs-pick"]').length === 11, null, { timeout: 15_000 }).catch(async () => console.log('STATES', await page.evaluate(`[...document.querySelectorAll('[data-printing]')].map((e) => e.getAttribute('data-printing')).join(',')`)))
        const states = (await page.evaluate(`(() => [...document.querySelectorAll('[data-printing]')].map((e) => e.getAttribute('data-printing')))()`)) as string[]
        assert.equal(states.filter((x) => x === 'failed').length, 1, `one row says its printings failed (${states.join(',')})`)
        assert.equal(states.length, 12, `every row has a printing control (${states.length} of 12)`)
        await page.screenshot({ path: path.join(outputDir, 'scan-printings-loaded.png') })
        await page.request.get(`${url}__printings-ok`)
        await page.locator('[data-printing="failed"] button').click()
        await page.waitForFunction(() => document.querySelectorAll('[data-printing="needs-pick"]').length === 12, null, { timeout: 15_000 })
        ;(report[tag] as Record<string, unknown>).printings = 'all 12 rows: picker shown; the failed one recovered on Retry'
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
