// The scan step's layout on a phone (2026-12-05, WI-3: "the camera fills the
// phone's width"; the follow-up the same day: "always at least 2 full list
// rows"). Mounts the real /scan route (scanLayoutFixture.tsx) with a fake
// camera at 390×844, 428×926, 428×781, 390×664 and a 1280×800 desktop, and
// asserts:
//   - phone: the list keeps its header and TWO whole rows (coords.ts
//     SCAN_LIST_FLOOR_PX, rows measured in scanReviewList.mts),
//   - phone: the whole reticle is on screen (the picture is cropped top and
//     bottom only into the reticle's empty margins),
//   - phone: the camera is as wide as that allows: no side bars at 390×844
//     and 428×926, and at 428×781 / 390×664 no narrower than the widest box
//     whose crop still shows the whole reticle (coords.ts cameraBox),
//   - phone: the status pill is not clipped,
//   - desktop: the old flex split (no fixed camera slot).
//
//   pnpm exec tsx tests/browser/scanLayout.mts
//
// Screenshots and a JSON of every measurement go to .cache/scan-layout (or
// $TEST_ARTIFACT_DIR/scan-layout).
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import tailwindcss from '../../apps/web/node_modules/@tailwindcss/vite/dist/index.mjs'
import { createServer } from '../../apps/web/node_modules/vite/dist/node/index.js'
import { RETICLE_CLEAR_PX, RETICLE_SPAN_FRAC, SCAN_LIST_FLOOR_PX } from '../../apps/web/src/scan/ui/coords'

const root = process.cwd()
const outputDir = process.env.TEST_ARTIFACT_DIR ? path.join(process.env.TEST_ARTIFACT_DIR, 'scan-layout') : path.join(root, '.cache/scan-layout')
await mkdir(outputDir, { recursive: true })
const fixture = path.join(root, 'tests/browser/scanLayoutFixture.tsx')
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Scan layout</title><div id="root"></div><script type="module" src="/@fs/${fixture}"></script>`
let printingsOk = false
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

const sizes = [
  { w: 390, h: 844 },
  { w: 428, h: 926 },
  { w: 428, h: 781 },
  { w: 390, h: 664 },
  { w: 1280, h: 800 },
]
/** The longest text-only status lines (statusLine.ts, O6). */
const LONG_LINES = [
  '9 scans need you — they’re in the list below',
  'Same card again · kept as a copy',
  'Scanned ✓ Ciphermaniac’s Codebreaking',
  'Got it — Basic Lightning Energy',
]
/** Where the camera must span the column outright (the crop alone keeps two rows). */
const FULL_WIDTH = new Set(['390x844', '428x926'])
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
const report: Record<string, unknown> = {}
try {
  for (const s of sizes) {
    const phone = s.w < 768
    const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone, permissions: ['camera'] })
    const page = await context.newPage()
    await page.goto(url)
    await page.waitForTimeout(1500) // Vite may re-optimise once on a cold start and reload.
    await page.waitForSelector('[data-scan-camera-wrap]', { timeout: 60_000 })
    await page.waitForTimeout(1500)
    const m = (await page.evaluate(`(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height, bottom: b.bottom, right: b.right } }
      const st = document.querySelector('[data-scan-status-text]')
      const wrap = document.querySelector('[data-scan-camera-wrap]')
      const list = wrap && wrap.nextElementSibling
      const lb = list ? list.getBoundingClientRect() : null
      return {
        vw: window.innerWidth,
        wrap: r('[data-scan-camera-wrap]'),
        cam: r('[data-scan-camera-view]'),
        video: r('[data-scan-camera-wrap] video'),
        list: lb ? { top: lb.top, height: lb.height, bottom: lb.bottom } : null,
        fixedSlot: !!(wrap && wrap.style.height),
        title: !!document.querySelector('[data-scan-title-bar]'),
        status: st ? { text: st.textContent, clipped: st.scrollWidth > st.clientWidth + 1 } : null,
      }
    })()`)) as {
      vw: number
      wrap: { left: number; width: number; height: number } | null
      cam: { left: number; width: number; height: number } | null
      video: { left: number; width: number; height: number } | null
      list: { height: number } | null
      fixedSlot: boolean
      title: boolean
      status: { text: string; clipped: boolean } | null
    }
    const tag = `${s.w}x${s.h}`
    const box = m.cam ?? m.video ?? m.wrap
    const bars = box ? { left: Math.round(box.left), right: Math.round(m.vw - (box.left + box.width)) } : null
    report[tag] = { ...m, bars }
    await page.screenshot({ path: path.join(outputDir, `scan-${tag}.png`) })
    if (phone) {
      assert.ok(m.fixedSlot, `${tag}: the camera has its width-sized slot`)
      assert.ok(m.list && m.list.height >= SCAN_LIST_FLOOR_PX - 1, `${tag}: two full list rows fit under the camera (${m.list?.height}px, floor ${SCAN_LIST_FLOOR_PX})`)
      assert.ok(m.cam, `${tag}: the camera box is measured`)
      const reticleH = m.cam!.width * RETICLE_SPAN_FRAC
      assert.ok(reticleH + 2 * RETICLE_CLEAR_PX <= m.cam!.height + 1, `${tag}: the whole reticle is on screen (${Math.round(reticleH)} in ${Math.round(m.cam!.height)})`)
      const widest = Math.min(m.vw, Math.floor((m.cam!.height - 2 * RETICLE_CLEAR_PX) / RETICLE_SPAN_FRAC))
      assert.ok(m.cam!.width >= widest - 1, `${tag}: the camera is as wide as the reticle allows (${Math.round(m.cam!.width)} of ${widest})`)
      if (FULL_WIDTH.has(tag)) assert.ok(bars && bars.left <= 1 && bars.right <= 1, `${tag}: no side bars (${JSON.stringify(bars)})`)
      ;(report[tag] as Record<string, unknown>).camBox = `${Math.round(m.cam!.width)}x${Math.round(m.cam!.height)}`
      if (m.status) assert.equal(m.status.clipped, false, `${tag}: the status pill is not clipped ("${m.status.text}")`)
      // O6: the longest text-only lines statusLine.ts can show, written into
      // the pill in turn (the arbiter itself is covered by statusLine.test.ts).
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
      ;(report[tag] as Record<string, unknown>).longLinesClipped = clipped
      assert.deepEqual(clipped, [], `${tag}: status lines clipped: ${clipped.join(' | ')}`)
    } else {
      assert.equal(m.fixedSlot, false, `${tag}: desktop keeps the flex split`)
      assert.ok(m.title, `${tag}: desktop keeps the title row`)
    }
    await context.close()
  }
} finally {
  await writeFile(path.join(outputDir, 'layout.json'), JSON.stringify(report, null, 2))
  await browser.close()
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
    assert.ok(m.barBottom <= m.vh + 0.5, `${tag}: the Verify bar is inside the viewport (bottom ${m.barBottom} of ${m.vh})`)
    assert.ok(m.tappable, `${tag}: a tap on "${m.label}" lands on the button`)
    assert.ok(m.camTop >= m.headerBottom - 0.5, `${tag}: the camera starts below the header (${m.camTop} vs ${m.headerBottom})`)
    assert.ok(m.camW * RETICLE_SPAN_FRAC + 2 * RETICLE_CLEAR_PX <= m.camH + 1, `${tag}: the whole reticle is on screen`)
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
  await writeFile(path.join(outputDir, 'layout.json'), JSON.stringify(report, null, 2))
  await browser2.close()
  await server.close()
}
console.log(JSON.stringify(report, null, 1))
console.log('scan layout: all checks passed')
console.log(`screenshots + report: ${outputDir}`)
