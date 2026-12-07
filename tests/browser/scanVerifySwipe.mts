// SWIPE REVIEW, THE DEFAULT VERIFY VIEW (2026-12-06). Mounts the real /scan
// route with four rows already scanned (scanVerifySwipeFixture.tsx), opens the
// verify step, and at the visible sizes of an iPhone in Safari (428×781,
// 428×845, 390×664, 390×844; deviceScaleFactor 2, touch) asserts:
//
//   - the verify step opens on SWIPE, and walks every card in scan order;
//   - the capture and the catalog image are side by side, both whole on
//     screen, not overlapping, each with its magnified number callout inside
//     it and its image loaded; the capture's callout quotes what OCR read, and
//     says nothing on a row nothing was read for;
//   - the controls sit above the Add bar and a tap at each lands on it;
//   - every action works from swipe: CONFIRM, CHANGE the card (from the
//     alternates, and from the catalogue search), pick the PRINTING (a swipe
//     right on an unpicked printing does not confirm), the QUANTITY, REMOVE —
//     and the Add bar counts the result.
//
//   pnpm exec tsx tests/browser/scanVerifySwipe.mts
//
// Screenshots and a JSON of every measurement go to $VERIFY_SWIPE_SHOTS, else
// $TEST_ARTIFACT_DIR/scan-verify-swipe, else .cache/scan-verify-swipe.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, type Page } from 'playwright'
import tailwindcss from '../../apps/web/node_modules/@tailwindcss/vite/dist/index.mjs'
import { createServer } from '../../apps/web/node_modules/vite/dist/node/index.js'

const root = process.cwd()
const outputDir = process.env.VERIFY_SWIPE_SHOTS
  ?? (process.env.TEST_ARTIFACT_DIR ? path.join(process.env.TEST_ARTIFACT_DIR, 'scan-verify-swipe') : path.join(root, '.cache/scan-verify-swipe'))
await mkdir(outputDir, { recursive: true })
const fixture = path.join(root, 'tests/browser/scanVerifySwipeFixture.tsx')
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Verify swipe</title><div id="root"></div><script type="module" src="/@fs/${fixture}"></script>`

const svgCard = (fill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" rx="4" fill="${fill}"/></svg>`)}`
const searchCard = (cardId: string, name: string, setId: string, setName: string, number: string, fill: string) => ({
  cardId, number, name, category: 'Pokemon', rarity: 'Common', artist: null, set: { setId, name: setName }, series: { slug: 'sv', name: 'Scarlet & Violet' },
  variantCount: 2, price: null, images: { low: svgCard(fill), high: svgCard(fill) },
})
const CHARM = [
  searchCard('sv3pt5-4', 'Charmander', 'sv3pt5', '151', '004', '#e8743b'),
  searchCard('sv3pt5-5', 'Charmeleon', 'sv3pt5', '151', '005', '#d9542b'),
]
const searches: string[] = []

const server = await createServer({
  root: path.join(root, 'apps/web'), configFile: false, appType: 'custom', logLevel: 'error',
  define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '""' },
  // hmr.overlay off: the engine's model assets do not load under this bare server.
  server: { host: '127.0.0.1', port: 0, hmr: { overlay: false } }, optimizeDeps: { entries: [fixture] },
  resolve: { alias: {
    react: path.join(root, 'apps/web/node_modules/react'), 'react-dom': path.join(root, 'apps/web/node_modules/react-dom'),
    'virtual:pwa-register': path.join(root, 'tests/browser/pwaRegisterStub.ts'),
    '@tanstack/react-query': path.join(root, 'apps/web/node_modules/@tanstack/react-query'),
    '@tanstack/react-router': path.join(root, 'apps/web/node_modules/@tanstack/react-router'),
  } },
  plugins: [tailwindcss(), { name: 'fixture-html', configureServer(vite) { vite.middlewares.use((req, res, next) => {
    if (req.url === '/' || req.url?.startsWith('/?')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return }
    const u = new URL(req.url ?? '/', 'http://x')
    // A row's printings: two for every card, ids unique to the card.
    if (/^(?:\/deckpal)?\/api\/cards\/[^/]+$/.test(u.pathname)) {
      const base = 1000 + [...u.pathname].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 9000, 0) * 2
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ variants: [
        { variantId: base, displayName: 'Normal', isPrimary: true, kind: 'normal', tier: 'standard', quantity: 0 },
        { variantId: base + 1, displayName: 'Reverse Holofoil', isPrimary: false, kind: 'reverse', tier: 'standard', quantity: 0 },
      ] }))
      return
    }
    if (/^(\/deckpal)?\/api\/search$/.test(u.pathname)) {
      const q = (u.searchParams.get('q') ?? '').toLowerCase()
      searches.push(q)
      const cards = q.startsWith('charm') ? CHARM : []
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ pagination: { page: 1, pageSize: 20, total: cards.length, pageCount: 1 }, cards }))
      return
    }
    // No account: every other API call is a 401. Nothing leaves this machine.
    if (/^(\/deckpal)?\/api\//.test(req.url ?? '')) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{}'); return }
    next()
  }) } }],
})
await server.listen()
const url = server.resolvedUrls!.local[0]!

const sizes = [{ w: 428, h: 781 }, { w: 428, h: 845 }, { w: 390, h: 664 }, { w: 390, h: 844 }]
const report: Record<string, unknown> = {}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }
interface Layout {
  vw: number
  vh: number
  card: Box | null
  panes: {
    kind: string
    box: Box
    callout: Box | null
    calloutImg: { loaded: boolean; w: number } | null
    caption: string | null
    /** The callout's crop alone (no caption), and how many times it enlarges the image. */
    crop: Box | null
    zoom: number | null
    rotate: boolean
    turn: string | null
  }[]
  face: Box | null
  numberRow: { height: number; cells: Box[] } | null
  controls: { label: string; box: Box; hit: boolean }[]
  barTop: number | null
  front: string | null
  progress: string | null
}

/** Everything a screenshot is checked for, measured in the page. */
async function measure(page: Page): Promise<Layout> {
  return (await page.evaluate(`(() => {
    const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height } }
    const front = document.querySelector('[data-swipe-card="front"]')
    const panes = front ? [...front.querySelectorAll('[data-compare]')].map((p) => {
      const c = p.querySelector('[data-callout]')
      const img = c && c.querySelector('img')
      const cap = c && c.querySelector(':scope > div + div')
      const crop = c && c.querySelector(':scope > div')
      const whole = crop && crop.querySelector(':scope > div')
      const main = p.querySelector(':scope > img')
      return {
        kind: p.getAttribute('data-compare'), box: r(p), callout: r(c),
        calloutImg: img ? { loaded: img.complete && img.naturalWidth > 0, w: img.naturalWidth } : null,
        caption: cap ? cap.textContent : null,
        crop: r(crop), zoom: whole ? whole.getBoundingClientRect().width / p.getBoundingClientRect().width : null,
        rotate: !!p.querySelector('[data-rotate-capture]'),
        turn: main ? main.style.transform || null : null,
      }
    }) : []
    const face = front && front.querySelector(':scope > div > div')
    const zoomRow = front && front.querySelector('[data-number-zoom]')
    const numberRow = zoomRow ? { height: zoomRow.getBoundingClientRect().height, cells: [...zoomRow.querySelectorAll('[data-zoom] > div > div')].map(r) } : null
    const controls = [...document.querySelectorAll('[data-swipe-controls] button, [data-swipe-controls] select')].map((b) => {
      const box = r(b)
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return { label: b.getAttribute('aria-label') || b.textContent, box, hit: !!hit && (hit === b || b.contains(hit)) }
    })
    const bar = document.querySelector('[data-fab-bar]')
    const prog = document.querySelector('[data-swipe-progress]')
    return { vw: window.innerWidth, vh: window.visualViewport ? window.visualViewport.height : window.innerHeight, card: r(front), face: r(face), numberRow, panes, controls, barTop: bar ? bar.getBoundingClientRect().top : null, front: front && front.getAttribute('data-row-id'), progress: prog && prog.textContent }
  })()`)) as Layout
}

const inside = (outer: Box, inner: Box, slack = 0.5) =>
  inner.left >= outer.left - slack && inner.top >= outer.top - slack && inner.right <= outer.right + slack && inner.bottom <= outer.bottom + slack
const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The card face: both images whole and apart, each callout inside its image, loaded. */
function checkFace(tag: string, m: Layout, expect: { panes: string[]; captions: Record<string, string | null> }) {
  const view: Box = { left: 0, top: 0, right: m.vw, bottom: m.barTop ?? m.vh, width: m.vw, height: m.vh }
  assert.ok(m.card, `${tag}: a front card`)
  assert.deepEqual(m.panes.map((p) => p.kind), expect.panes, `${tag}: the panes`)
  for (const p of m.panes) {
    assert.ok(inside(view, p.box), `${tag}: the ${p.kind} image is whole on screen, above the Add bar (${JSON.stringify(p.box)})`)
    assert.ok(inside(m.card!, p.box), `${tag}: the ${p.kind} image is inside its card`)
    assert.ok(p.box.width >= 120, `${tag}: the ${p.kind} image is a usable size (${Math.round(p.box.width)}px wide)`)
    if (p.kind === 'match-empty') continue
    assert.ok(p.callout, `${tag}: the ${p.kind} image has its callout`)
    assert.ok(inside(p.box, p.callout!), `${tag}: the ${p.kind} callout is inside its image (${JSON.stringify(p.callout)} in ${JSON.stringify(p.box)})`)
    assert.ok(p.callout!.height >= 40, `${tag}: the ${p.kind} callout is legible-size (${Math.round(p.callout!.height)}px tall)`)
    assert.ok(p.calloutImg?.loaded, `${tag}: the ${p.kind} callout's image loaded`)
    assert.equal(p.caption, expect.captions[p.kind] ?? null, `${tag}: the ${p.kind} callout's caption`)
    // A REAL ENLARGEMENT IN THE CORNER (PR #446 review): the crop shows the
    // image at about twice its size, and is no box over the bottom third.
    assert.ok(p.zoom! >= 1.8, `${tag}: the ${p.kind} callout enlarges the number (${p.zoom!.toFixed(2)}x)`)
    assert.ok(p.crop!.height <= p.box.height * 0.3, `${tag}: the ${p.kind} callout is an inset, not a band (${Math.round(p.crop!.height)} of ${Math.round(p.box.height)}px)`)
    assert.ok(p.callout!.bottom >= p.box.bottom - 4, `${tag}: the ${p.kind} callout sits in the bottom corner`)
  }
  // NO BAND OF NOTHING ABOVE THE CARD (PR #446 review): the images are as wide
  // as the screen allows, and the height they cannot use goes to the enlarged
  // numbers row, so the card reaches (nearly) the top of the stack.
  const gap = m.face!.top - m.card!.top
  assert.ok(gap <= 56, `${tag}: no band above the card (${Math.round(gap)}px)`)
  if (m.numberRow && m.numberRow.height > 0) {
    assert.ok(m.numberRow.height >= 52, `${tag}: the numbers row is all or nothing (${m.numberRow.height}px)`)
    for (const c of m.numberRow.cells) assert.ok(inside(m.face!, c), `${tag}: the enlarged number is inside the card`)
  }
  if (m.panes.length === 2) assert.ok(!overlap(m.panes[0]!.box, m.panes[1]!.box), `${tag}: the two images do not overlap`)
  for (const c of m.controls) {
    assert.ok(c.box.bottom <= (m.barTop ?? m.vh) + 0.5, `${tag}: "${c.label}" is above the Add bar (${c.box.bottom} vs ${m.barTop})`)
    assert.ok(c.hit, `${tag}: a tap on "${c.label}" lands on it`)
  }
}

const front = async (page: Page, id: string) => page.waitForSelector(`[data-swipe-card="front"][data-row-id="${id}"]`, { timeout: 10_000 })
const shot = async (page: Page, name: string) => page.screenshot({ path: path.join(outputDir, name) })
const addLabel = async (page: Page) => (await page.locator('[data-fab-bar] button').innerText()).trim()
const settle = (page: Page, ms = 450) => page.waitForTimeout(ms)
/** Every image on the front card decoded: what the screenshot is checked against. */
const imagesReady = (page: Page) =>
  page.waitForFunction(() => [...document.querySelectorAll('[data-swipe-card="front"] img')].every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0), null, { timeout: 10_000 })

const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
try {
  for (const s of sizes) {
    const tag = `${s.w}x${s.h}`
    const rec: Record<string, unknown> = {}
    report[tag] = rec
    const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] })
    const page = await context.newPage()
    await page.goto(url)
    await page.waitForTimeout(1500) // Vite may re-optimise once on a cold start and reload.
    await page.waitForSelector('[data-fab-bar] button', { timeout: 60_000 })
    await page.locator('[data-fab-bar] button').click()

    // ── 1. Swipe is the default, and starts at the first card scanned ──
    await page.waitForSelector('[data-swipe-review]', { timeout: 10_000 })
    await front(page, 'row-pikachu')
    await imagesReady(page)
    await settle(page)
    let m = await measure(page)
    rec.confident = m
    assert.equal(m.progress, '1 of 4', `${tag}: progress`)
    checkFace(`${tag} confident`, m, { panes: ['capture', 'match'], captions: { capture: 'Read SVI 063/198', match: 'Card 063' } })
    assert.ok(!m.panes[0]!.rotate, `${tag}: a capture with a read is upright, and offers no turn`)
    await shot(page, `${tag}-1-confident.png`)

    // ── CONFIRM ──
    await page.getByRole('button', { name: 'Confirm card' }).click()
    await front(page, 'row-needs-you')
    await imagesReady(page)
    await settle(page)
    m = await measure(page)
    rec.needsYou = m
    assert.equal(m.progress, '2 of 4', `${tag}: confirming advanced the walk`)
    checkFace(`${tag} needs-you`, m, { panes: ['capture', 'match-empty'], captions: { capture: 'Read MEW 004/165' } })
    await shot(page, `${tag}-2-needs-you.png`)

    // ── CHANGE (search): the list's picker, opened from swipe ──
    await page.getByRole('button', { name: 'Pick the card' }).click()
    const picker = page.locator('[data-picker]')
    await picker.waitFor()
    await settle(page, 300)
    const pk = (await picker.boundingBox())!
    rec.picker = pk
    assert.ok(pk.y >= 0 && pk.x >= 0 && pk.x + pk.width <= s.w + 0.5, `${tag}: the picker is on screen (${JSON.stringify(pk)})`)
    const search = page.getByRole('searchbox', { name: 'Search all cards' })
    const sb = (await search.boundingBox())!
    assert.ok(sb.y + sb.height <= s.h * 0.55, `${tag}: the search box is in the upper half, clear of a keyboard (${Math.round(sb.y + sb.height)} of ${s.h})`)
    assert.ok(await page.locator('[data-picker] [role=menuitem]', { hasText: 'Charmander' }).isVisible(), `${tag}: the read's candidate is offered`)
    await shot(page, `${tag}-4-picker.png`)
    await search.fill('charm')
    await page.waitForSelector('[data-search-results] [role=menuitem]')
    await settle(page, 200)
    await shot(page, `${tag}-4-picker-search.png`)
    await page.locator('[data-search-results] [role=menuitem]', { hasText: 'Charmander' }).click()
    // Named in place: still the front card, now asking for its printing.
    await front(page, 'row-needs-you')
    await page.waitForSelector('[data-swipe-printing="needs-pick"]', { timeout: 10_000 })
    assert.match(await page.locator('[data-swipe-card="front"]').innerText(), /Charmander/, `${tag}: the search pick named the card`)

    // ── PRINTING, then CONFIRM ──
    await page.locator('[data-swipe-printing]').selectOption({ label: 'Reverse Holofoil' })
    await page.getByRole('button', { name: 'Confirm card' }).click()

    // ── 3. A card whose printing is still to pick ──
    await front(page, 'row-charizard')
    await imagesReady(page)
    await settle(page)
    m = await measure(page)
    rec.printingPick = m
    checkFace(`${tag} printing`, m, { panes: ['capture', 'match'], captions: { capture: 'Read 4/102', match: 'Card 4' } })
    assert.equal(await page.locator('[data-swipe-printing]').getAttribute('data-swipe-printing'), 'needs-pick', `${tag}: the printing is asked for`)
    assert.equal(await addLabel(page), 'Pick printings for 1 card', `${tag}: the Add bar waits for it`)
    await shot(page, `${tag}-3-printing-pick.png`)
    // A confirm with the printing unpicked does not confirm.
    await page.getByRole('button', { name: 'Confirm card' }).click()
    await settle(page, 300)
    assert.equal((await measure(page)).front, 'row-charizard', `${tag}: an unpicked printing is not confirmed`)
    await page.locator('[data-swipe-printing]').selectOption({ label: '1st Edition Holofoil' })
    assert.equal(await page.locator('[data-swipe-printing]').getAttribute('data-swipe-printing'), 'picked', `${tag}: the printing is picked`)

    // ── QUANTITY ──
    await page.getByRole('button', { name: 'One more' }).click()
    assert.equal(await page.locator('[data-swipe-quantity]').innerText(), '2', `${tag}: the quantity went up`)
    assert.match((await page.locator('[data-swipe-card="front"]').innerText()).replace(/\s+/g, ' '), /0 \+ 2 → 2/, `${tag}: "You'll have" follows the quantity`)
    await shot(page, `${tag}-3b-printing-picked.png`)
    await page.getByRole('button', { name: 'Confirm card' }).click()

    // ── 4. Nothing read: the crop alone. CHANGE (alternates), then REMOVE ──
    await front(page, 'row-eevee')
    await imagesReady(page)
    await settle(page)
    m = await measure(page)
    rec.noRead = m
    checkFace(`${tag} no-read`, m, { panes: ['capture', 'match'], captions: { capture: null, match: 'Card 125' } })
    // Captured sideways and nothing read: orientation unknown, so it can be turned.
    assert.ok(m.panes[0]!.rotate, `${tag}: an unread capture offers the turn`)
    assert.ok(!m.panes[1]!.rotate, `${tag}: the catalog image is never turned`)
    await shot(page, `${tag}-5-no-read.png`)
    await page.getByRole('button', { name: 'Turn your scan a quarter turn' }).click()
    await settle(page, 200)
    m = await measure(page)
    rec.noReadTurned = m
    assert.match(m.panes[0]!.turn ?? '', /rotate\(90deg\)/, `${tag}: one tap turns the capture a quarter`)
    checkFace(`${tag} no-read turned`, m, { panes: ['capture', 'match'], captions: { capture: null, match: 'Card 125' } })
    await shot(page, `${tag}-5b-no-read-turned.png`)
    await page.getByRole('button', { name: 'Change card' }).click()
    await page.locator('[data-picker] [role=menuitem]', { hasText: 'Flareon' }).click()
    await front(page, 'row-eevee')
    assert.match(await page.locator('[data-swipe-card="front"]').innerText(), /Flareon/, `${tag}: the alternate renamed the card`)
    await page.getByRole('button', { name: 'Remove' }).click()
    await page.waitForSelector('text=All caught up', { timeout: 10_000 })
    assert.match(await page.locator('[data-swipe-review], .flex-1:has-text("All caught up")').first().innerText(), /3 of 3 confirmed/, `${tag}: the walk is done`)
    await settle(page, 400)
    assert.equal(await addLabel(page), 'Add 4 cards', `${tag}: the Add bar counts 1 + 1 + 2`)
    await shot(page, `${tag}-6-done.png`)

    // ── The list view still works, and agrees ──
    await page.getByRole('button', { name: 'list', exact: true }).click()
    await page.waitForSelector('[data-verify-feed]')
    const listText = await page.locator('[data-verify-feed]').innerText()
    for (const n of ['Pikachu', 'Charmander', 'Charizard']) assert.ok(listText.includes(n), `${tag}: the list has ${n}`)
    assert.ok(!listText.includes('Flareon') && !listText.includes('Eevee'), `${tag}: the removed card is gone from the list`)
    await shot(page, `${tag}-7-list.png`)
    rec.searches = [...searches]
    await context.close()
  }
} finally {
  await writeFile(path.join(outputDir, 'verify-swipe.json'), JSON.stringify(report, null, 2))
  await browser.close()
  await server.close()
}
console.log('verify swipe: all checks passed')
console.log(`screenshots + report: ${outputDir}`)
