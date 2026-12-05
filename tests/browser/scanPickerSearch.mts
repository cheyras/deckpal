// The picker's catalogue search (WI-9 of the 2026-12-05 round, ledger O4): on a
// needs-input row whose right card the picker does not offer (the session's
// Grass, Water and Fighting energies, F17-F19), type a name, pick a result, and
// the row becomes that card and asks for its printing — the same path as a
// suggestion. Mounts the real Verify list (scanPickerSearchFixture.tsx); the
// only request is `GET /api/search`, answered here, so every request is seen.
//
// At 390×844, 428×926, 428×781 (the owner's Safari page) with touch, and
// 1280×800. The on-screen keyboard cannot be shown by a desktop browser
// (AGENTS.md verification standard 1), and tools/ios-sim needs macOS. So it is
// modelled two ways, and both must hold after the box is focused:
//   overlay  iOS: the layout viewport keeps its height and the keyboard covers
//            the bottom KEYBOARD px of it; the box must sit above that.
//   shrink   the page shrinks to the space above the keyboard (Android, and
//            iOS's visualViewport resize); the box must be inside it.
//
//   pnpm exec tsx tests/browser/scanPickerSearch.mts
//
// Screenshots and a JSON of every measurement go to .cache/scan-picker-search.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, type Page } from 'playwright'
import tailwindcss from '../../apps/web/node_modules/@tailwindcss/vite/dist/index.mjs'
import { createServer } from '../../apps/web/node_modules/vite/dist/node/index.js'

const root = process.cwd()
const outputDir = process.env.TEST_ARTIFACT_DIR ? path.join(process.env.TEST_ARTIFACT_DIR, 'scan-picker-search') : path.join(root, '.cache/scan-picker-search')
await mkdir(outputDir, { recursive: true })
const fixture = path.join(root, 'tests/browser/scanPickerSearchFixture.tsx')
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Scan picker search</title><div id="root"></div><script type="module" src="/@fs/${fixture}"></script>`

/** The catalogue: what `GET /api/search?q=` answers, by query. */
const card = (cardId: string, name: string, setId: string, setName: string, number: string) => ({
  cardId, number, name, category: 'Energy', rarity: 'Common', artist: null, set: { setId, name: setName }, series: { slug: 'x', name: 'x' },
  variantCount: 2, price: null,
  images: { low: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" fill="#3a3"/></svg>')}`, high: '' },
})
const GRASS = [
  card('sve-001', 'Grass Energy', 'sve', 'Scarlet & Violet Energy', '001'),
  card('mee-001', 'Grass Energy', 'mee', 'Mega Evolution Energy', '001'),
  card('swsh-g', 'Grass Energy', 'swshe', 'Sword & Shield Energy', '001'),
]
/** The answer for the abandoned first keystrokes: never to be shown. */
const GR = [card('sv7-groudon', 'Groudon', 'sv7', 'Stellar Crown', '089')]
const searches: string[] = []
const server = await createServer({
  root: path.join(root, 'apps/web'), configFile: false, appType: 'custom', logLevel: 'error',
  define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '""' },
  server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { entries: [fixture] },
  resolve: { alias: {
    react: path.join(root, 'apps/web/node_modules/react'), 'react-dom': path.join(root, 'apps/web/node_modules/react-dom'),
    'virtual:pwa-register': path.join(root, 'tests/browser/pwaRegisterStub.ts'),
  } },
  plugins: [tailwindcss(), { name: 'fixture-html', configureServer(vite) { vite.middlewares.use((req, res, next) => {
    if (req.url === '/' || req.url?.startsWith('/?')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return }
    const u = new URL(req.url ?? '/', 'http://x')
    if (/^(\/deckpal)?\/api\/search$/.test(u.pathname)) {
      const q = (u.searchParams.get('q') ?? '').toLowerCase()
      searches.push(q)
      if (q === 'zzz') { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"boom"}'); return }
      const cards = q.startsWith('grass') ? GRASS : q === 'gr' ? GR : []
      // The abandoned query answers slowly, so the newer one could overtake it.
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ pagination: { page: 1, pageSize: 20, total: cards.length, pageCount: 1 }, cards }))
      }, q === 'gr' ? 900 : 100)
      return
    }
    if (/^(\/deckpal)?\/api\//.test(req.url ?? '')) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{}'); return }
    next()
  }) } }],
})
await server.listen()
const url = server.resolvedUrls!.local[0]!

const report: Record<string, unknown> = {}
const browser = await chromium.launch()
const wait = (page: Page, ms: number) => page.waitForTimeout(ms)
type Box = { x: number; y: number; w: number; h: number }
const BOX = `(e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }`
const boxOf = (page: Page, sel: string) => page.evaluate(`(${BOX})(document.querySelector(${JSON.stringify(sel)}))`) as Promise<Box | null>
/** The visible picker's result and candidate names. */
const pickerNames = (page: Page) =>
  page.evaluate(`[...document.querySelectorAll('[data-picker] [role=menuitem]')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`) as Promise<string[]>
const rowStates = (page: Page) =>
  page.evaluate(`[...document.querySelectorAll('[data-entry-state]')].map((e) => e.getAttribute('data-entry-state'))`) as Promise<string[]>

/** Height of the on-screen keyboard with its suggestion bar, by viewport width (iPhone 16 Pro / Pro Max, portrait). */
const keyboard = (width: number) => (width >= 428 ? 346 : 336)

async function run(width: number, height: number, phone: boolean) {
  const tag = `${width}x${height}`
  const r: Record<string, unknown> = {}
  report[tag] = r
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone })
  const page = await context.newPage()
  const failed: string[] = []
  page.on('requestfailed', (req) => { if (req.url().includes('/api/search')) failed.push(new URL(req.url()).searchParams.get('q') ?? '') })
  await page.goto(url)
  await wait(page, 1500)
  await page.waitForFunction(() => !!window.harness && document.querySelectorAll('[data-entry-state]').length === 9)
  await wait(page, 600)
  searches.length = 0

  // ── 1. The last needs-input row's picker: no request until two characters ──
  const needs = page.locator('[data-entry-state="needs-input"]')
  assert.equal(await needs.count(), 3)
  const last = needs.last()
  await last.scrollIntoViewIfNeeded()
  await last.getByRole('button', { name: 'pick a match' }).click()
  await wait(page, 300)
  const input = page.getByRole('searchbox', { name: 'Search all cards' })
  assert.ok(await input.isVisible(), `${tag}: the picker has a search box`)
  assert.equal(await input.getAttribute('placeholder'), 'Search cards')
  r.candidatesBefore = await pickerNames(page)
  assert.ok((r.candidatesBefore as string[]).some((n) => n.startsWith('Reversal Energy')), `${tag}: the offered candidates show first`)
  r.readChip = await page.locator('[data-picker]').getByText('read MEE 006').count()
  assert.equal(r.readChip, 1, `${tag}: the read is a chip beside the box`)
  await page.screenshot({ path: path.join(outputDir, `${tag}-1-picker-open.png`) })

  // ── 2. Focus: the box lifts clear of the keyboard ──
  if (phone) await input.tap()
  else await input.click()
  await wait(page, 400)
  const K = keyboard(width)
  const focused = await boxOf(page, '[data-picker] input')
  r.inputOnFocus = focused
  r.keyboard = phone ? { model: 'overlay', height: K, visibleBottom: height - K } : null
  if (phone) {
    assert.ok(focused && focused.y + focused.h <= height - K - 8, `${tag}: the box (bottom ${focused && focused.y + focused.h}) is above an overlaid ${K}px keyboard (top ${height - K})`)
    assert.ok(focused && focused.y >= 64, `${tag}: the box is below the app header`)
    r.barTop = (await page.locator('button', { hasText: /need you|Pick printings|Add/ }).last().boundingBox())!.y
  }
  assert.equal(searches.length, 0, `${tag}: focusing the empty box asks nothing`)

  // ── 3. Type fast: only the last query's results ever render ──
  await input.pressSequentially('gr', { delay: 40 })
  await wait(page, 400) // past the debounce: the 'gr' request is out (slow)
  await input.pressSequentially('ass energy', { delay: 40 })
  await page.waitForSelector('[data-search-results] [role=menuitem]')
  await wait(page, 1200) // long enough for the abandoned 'gr' answer to have arrived
  const results = await pickerNames(page)
  r.results = results
  r.searchesMade = [...searches]
  r.abortedRequests = [...failed]
  // The read set (MEE, from the row's read candidates) leads; the rest keep the catalogue's order.
  assert.deepEqual(
    results,
    ['Grass EnergyMega Evolution Energy · #001', 'Grass EnergyScarlet & Violet Energy · #001', 'Grass EnergySword & Shield Energy · #001'],
    `${tag}: only the last query's results, read set first: ${results.join(' | ')}`,
  )
  assert.ok(!results.some((n) => /Groudon|Reversal/.test(n)), `${tag}: the candidates are replaced, and the abandoned 'gr' answer never shows`)
  assert.ok(!/%/.test(await page.locator('[data-search-results]').innerText()), `${tag}: a search hit shows no percentage`)
  assert.deepEqual(searches, ['gr', 'grass energy'], `${tag}: one request per pause, none per keystroke`)
  assert.deepEqual(failed, ['gr'], `${tag}: the abandoned request was aborted`)
  const after = await boxOf(page, '[data-picker] input')
  r.inputWithResults = after
  const barTop = async () => (await page.locator('button', { hasText: /need you|Pick printings|Add/ }).last().boundingBox())!.y
  if (phone) {
    assert.ok(after && after.y + after.h <= height - K - 8, `${tag}: with results, the box is still above the keyboard (${JSON.stringify(after)})`)
    // The shrink model: the keyboard arrives just after the tap and the page
    // shrinks to the space above it (the visual viewport resizes); the box must
    // land inside that space and above the Add bar, which moves up with it.
    await input.blur()
    await wait(page, 200)
    await input.tap()
    await wait(page, 60)
    await page.setViewportSize({ width, height: height - K })
    await wait(page, 500)
    const shrunk = await boxOf(page, '[data-picker] input')
    const bar = await barTop()
    r.inputShrunk = shrunk
    r.barTopShrunk = bar
    assert.ok(shrunk && shrunk.y >= 64 && shrunk.y + shrunk.h <= bar - 4, `${tag}: in a viewport ${height - K}px tall the box is below the header and above the Add bar at ${bar} (${JSON.stringify(shrunk)})`)
    await page.screenshot({ path: path.join(outputDir, `${tag}-2-results-keyboard-shrink.png`) })
    await page.setViewportSize({ width, height })
    await wait(page, 300)
  } else {
    assert.ok(after && after.y + after.h <= (await barTop()) - 4, `${tag}: the box is above the Add bar`)
  }
  // No sideways overflow: the document and the popover stay inside the width.
  r.scrollWidth = await page.evaluate('document.documentElement.scrollWidth')
  const pop = await boxOf(page, '[data-picker]')
  r.picker = pop
  assert.ok((r.scrollWidth as number) <= width, `${tag}: no horizontal overflow`)
  assert.ok(pop && pop.x >= 0 && pop.x + pop.w <= width, `${tag}: the picker is inside the viewport`)
  await page.screenshot({ path: path.join(outputDir, `${tag}-3-results.png`) })

  // ── 4. Pick a result: the row becomes the card and asks for its printing ──
  const before = await rowStates(page)
  await page.locator('[data-search-results] [role=menuitem]', { hasText: 'Mega Evolution Energy' }).click()
  await wait(page, 500)
  const states = await rowStates(page)
  r.rowStates = { before, after: states }
  assert.equal(states.filter((s) => s === 'needs-input').length, 2, `${tag}: one fewer needs-input row`)
  const row = page.locator('[data-entry-state]').nth(8)
  assert.equal((await row.locator('.fe-name').textContent())?.trim(), 'Grass Energy', `${tag}: the row is named by the pick`)
  assert.ok(/Mega Evolution Energy/.test(await row.innerText()), `${tag}: with the picked printing's set`)
  assert.equal(await row.getByText('Which printing?').count(), 1, `${tag}: and it asks for the printing, as a suggestion's pick does`)
  r.bar = await page.locator('button', { hasText: /need you|Pick printings|Add/ }).last().innerText()
  assert.ok(/2 need you/.test(r.bar as string), `${tag}: the bar counts it as named (${r.bar})`)
  await page.screenshot({ path: path.join(outputDir, `${tag}-4-picked.png`) })

  // ── 5. Clearing the box brings the candidates back; a failed search leaves them ──
  const other = page.locator('[data-entry-state="needs-input"]').first()
  await other.scrollIntoViewIfNeeded()
  await other.getByRole('button', { name: 'pick a match' }).click()
  await wait(page, 300)
  searches.length = 0
  await input.fill('gr')
  await wait(page, 100)
  await input.fill('')
  await wait(page, 600)
  r.afterClear = await pickerNames(page)
  assert.ok((r.afterClear as string[]).some((n) => n.startsWith('Reversal Energy')), `${tag}: cleared, the candidates are back`)
  assert.deepEqual(searches, [], `${tag}: a query cleared inside the debounce asks nothing`)
  await input.fill('zzz')
  await page.getByText('Search is unavailable').waitFor()
  r.afterError = await pickerNames(page)
  assert.ok((r.afterError as string[]).some((n) => n.startsWith('Reversal Energy')), `${tag}: a failed search leaves the candidates`)
  await page.screenshot({ path: path.join(outputDir, `${tag}-5-unavailable.png`) })
  await context.close()
}

try {
  await run(390, 844, true)
  await run(428, 926, true)
  await run(428, 781, true)
  await run(1280, 800, false)
  console.log(JSON.stringify(report, null, 2))
  await writeFile(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2))
  console.log('scan picker search: all checks passed')
} finally {
  await browser.close()
  await server.close()
  console.log(`screenshots + report: ${outputDir}`)
}
