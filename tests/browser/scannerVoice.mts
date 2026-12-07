// Scanner voice, in a real browser: the shipping hook, controls and list
// (tests/browser/scannerVoiceFixture.tsx) driven by a FAKE SpeechRecognition installed
// before the page loads, on Playwright's fake clock so the 4 s hold and the 20 s
// watchdog are exercised exactly rather than slept through. Interim and final
// results, a refusal, Chrome's session-per-utterance, iOS's silent death, an
// engine that ends every session at once, page hide/show and unmount.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, type Page } from 'playwright'
import tailwindcss from '../../apps/web/node_modules/@tailwindcss/vite/dist/index.mjs'
import { createServer } from '../../apps/web/node_modules/vite/dist/node/index.js'

const root = process.cwd()
const outputDir = process.env.TEST_ARTIFACT_DIR ? path.join(process.env.TEST_ARTIFACT_DIR, 'scanner-voice') : path.join(root, '.cache/scanner-voice')
await mkdir(outputDir, { recursive: true })
const fixture = path.join(root, 'tests/browser/scannerVoiceFixture.tsx')
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Scanner voice proof</title><div id="root"></div><script type="module" src="/@fs/${fixture}"></script>`
const server = await createServer({
  root: path.join(root, 'apps/web'), configFile: false, appType: 'custom',
  define: { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '""' },
  server: { host: '127.0.0.1', port: Number(process.env.SCANNER_VOICE_PORT ?? 0), strictPort: true }, optimizeDeps: { entries: [fixture] },
  resolve: { alias: { react: path.join(root, 'apps/web/node_modules/react'), 'react-dom': path.join(root, 'apps/web/node_modules/react-dom') } },
  plugins: [tailwindcss(), { name: 'fixture-html', configureServer(vite) { vite.middlewares.use((req, res, next) => { if (req.url !== '/') return next(); res.writeHead(200, { 'content-type': 'text/html' }); res.end(html) }) } }],
})

/** Installed before the app: a recognizer the test drives, keeping every
 *  session it was asked to open. A string, not a function: tsx wraps functions
 *  in helpers (`__name`) that do not exist inside the page. */
const installFakeSpeech = `(() => {
  const S = { sessions: [], starts: 0, aborts: 0, live: null }
  class FakeRec {
    constructor() { this.results = []; this.aborted = false; S.sessions.push(this) }
    start() { S.starts++; S.live = this }
    abort() { S.aborts++; this.aborted = true; if (S.live === this) S.live = null }
  }
  S.open = () => { S.live.onstart?.({}); S.live.onaudiostart?.({}) }
  S.say = (text, isFinal, alts = []) => {
    const r = S.live, last = r.results.at(-1)
    const i = last && !last.isFinal ? r.results.length - 1 : r.results.length
    r.results[i] = Object.assign([text, ...alts].map((transcript) => ({ transcript })), { isFinal })
    r.onresult?.({ resultIndex: i, results: r.results })
  }
  S.fail = (error) => { const r = S.live; r.onerror?.({ error }); r.onend?.({}) }
  S.end = () => { const r = S.live; S.live = null; r.onend?.({}) }
  Object.assign(window, { SpeechRecognition: FakeRec, webkitSpeechRecognition: FakeRec, speech: S })
})()`

type Speech = { starts: number; aborts: number; sessions: { aborted: boolean }[]; live: unknown }
const speech = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as { speech: Speech }).speech
  return { starts: s.starts, aborts: s.aborts, sessions: s.sessions.length, live: !!s.live }
})
const drive = (page: Page, fn: 'open' | 'end', ...args: unknown[]) =>
  page.evaluate(([fn, args]) => (window as never as { speech: Record<string, (...a: unknown[]) => void> }).speech[fn as string](...(args as unknown[])), [fn, args] as const)
const say = (page: Page, text: string, isFinal = true, alts: string[] = []) =>
  page.evaluate(([t, f, a]) => (window as never as { speech: { say: (...x: unknown[]) => void } }).speech.say(t, f, a), [text, isFinal, alts] as const)
const fail = (page: Page, error: string) =>
  page.evaluate((e) => (window as never as { speech: { fail: (e: string) => void } }).speech.fail(e), error)
const harness = (page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([fn, args]) => (window as never as { harness: Record<string, (...a: unknown[]) => unknown> }).harness[fn as string](...(args as unknown[])), [fn, args] as const)

/** Poll in REAL time — the page's own timers are on the fake clock — for a
 *  React commit that follows a state change made from outside. */
async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 40; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 50)) }
  assert.fail(what)
}

/** Pretend the page was hidden or shown. A string for the same `__name` reason. */
const visibility = (state: 'hidden' | 'visible') =>
  `Object.defineProperty(document, 'visibilityState', { configurable: true, get() { return '${state}' } }); document.dispatchEvent(new Event('visibilitychange'))`

async function checkTranscriptReport(page: Page, phrase: string) {
  const caption = page.locator('[data-voice-caption]')
  const bounds = await caption.boundingBox()
  assert.ok(bounds, 'the spoken caption is visible before capture')
  const wrapper = caption.locator('xpath=..')
  assert.notEqual(await wrapper.getAttribute('data-bug-capture-ignore'), null, 'the caption is excluded from bug screenshots')
  await page.getByRole('button', { name: 'Report a bug or feature request' }).click()
  await page.clock.runFor(100)
  const dialog = page.getByRole('dialog', { name: 'Report a bug' })
  const shot = dialog.locator('img[alt="Screenshot of the current page that will be saved separately"]')
  await shot.waitFor()
  const shotData = await shot.getAttribute('src')
  const cameraPixels = await shot.evaluate((img, box) => {
    const canvas = document.createElement('canvas')
    canvas.width = (img as HTMLImageElement).naturalWidth
    canvas.height = (img as HTMLImageElement).naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img as HTMLImageElement, 0, 0)
    const pixels = ctx.getImageData(Math.ceil(box.x), Math.ceil(box.y), Math.floor(box.width), Math.floor(box.height)).data
    let bright = 0
    for (let i = 0; i < pixels.length; i += 4) if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 60) bright++
    return bright
  }, bounds)
  assert.equal(cameraPixels, 0, 'the actual captured JPEG has no caption pixels on the black camera')
  assert.equal(await dialog.getByLabel('Include screenshot').isChecked(), true)
  await dialog.getByRole('textbox').fill('The scanner needs attention')
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click()
  await dialog.getByText('Thanks — your report was saved.').waitFor()
  const payload = await page.evaluate(() => (window as unknown as { bugPayload: Record<string, unknown> }).bugPayload)
  assert.equal(payload.screenshot, shotData, 'the inspected screenshot was included in the submitted report')
  for (const [field, value] of Object.entries(payload)) {
    if (field === 'screenshot') continue
    assert.doesNotMatch(String(value), new RegExp(phrase, 'i'), `${field} must not copy speech into the report`)
  }
  await dialog.getByRole('button', { name: 'Done' }).click()
  await dialog.waitFor({ state: 'hidden' })
}

let browser
try {
  await server.listen()
  const address = server.httpServer?.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch()
  const results: Record<string, unknown> = {}
  for (const [name, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]] as const) {
    const page = await browser.newPage({ viewport: { width, height } })
    let external = 0
    await page.route('**/*', async (route) => {
      if (new URL(route.request().url()).origin !== origin) { external++; await route.abort('blockedbyclient'); return }
      if (route.request().url().endsWith('/deckpal/api/public-config')) {
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ bugReportsPublic: false }) }); return
      }
      if (route.request().url().endsWith('/deckpal/api/bugs')) {
        await page.evaluate((payload) => { (window as unknown as { bugPayload: unknown }).bugPayload = payload }, route.request().postDataJSON())
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'voice-fixture-report' }) }); return
      }
      await route.continue()
    })
    await page.addInitScript({ content: installFakeSpeech })
    await page.clock.install({ time: new Date('2026-09-26T12:00:00Z') })
    await page.goto(origin)
    const rows = page.locator('[data-entry-state]')
    await rows.nth(2).waitFor()
    const toggle = page.getByRole('button', { name: 'Voice commands' })
    const live = page.locator('[role="status"][aria-live="polite"]')
    const row = (n: number) => rows.nth(n)

    // Off by default; the explainer comes before the recognizer is ever built.
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    await toggle.click()
    const primer = page.getByRole('dialog', { name: 'Voice commands' })
    await primer.getByText('DeckPal never receives, records or stores your audio').waitFor()
    assert.equal((await speech(page)).sessions, 0, 'no recognizer before the reader agrees')
    await primer.getByRole('button', { name: 'Turn on voice' }).click()
    assert.equal((await speech(page)).starts, 1)
    await drive(page, 'open')
    await page.locator('[data-voice-status="listening"]').waitFor()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')

    // Interim words stream onto the camera; the final lands as a PENDING chip
    // on "that one" (the last capture), and the list has not changed yet.
    await say(page, "that one's a", false)
    await say(page, "that one's a reverse", false)
    await page.locator('[data-voice-interim]').waitFor()
    assert.match((await page.locator('[data-voice-interim]').textContent()) ?? '', /that one's a reverse/)
    await checkTranscriptReport(page, "that one's a reverse")
    await say(page, "that one's a reverse hollow", true, ["that one's a reverse holo"])
    const pending = row(2).locator('[data-voice-pending="printing"]')
    assert.notEqual(await pending.locator('xpath=..').getAttribute('data-bug-capture-ignore'), null, 'pending voice chips are excluded from bug screenshots')
    await pending.waitFor()
    assert.equal((await pending.textContent())?.trim(), 'Reverse Holofoil')
    assert.equal(await row(2).locator('[data-printing="needs-pick"]').count(), 1, 'still pending, nothing applied')
    await page.clock.runFor(100)
    assert.match((await live.textContent()) ?? '', /Venonat → Reverse Holofoil/)
    await page.screenshot({ path: path.join(outputDir, `${name}-pending.png`) })
    // Measured while the chips, caption and toggle are all on screen, which is
    // when something could be too wide.
    const overflowAt = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    let overflow = await overflowAt()
    // The hold ends and the reader's pick is made for them.
    await page.clock.runFor(4_200)
    await pending.waitFor({ state: 'detached' })
    assert.equal((await row(2).locator('[data-printing="resolved"]').textContent())?.trim(), 'Reverse Holofoil')

    // An explicit name beats "that one"; quantity and printing in one breath.
    await say(page, 'two first edition charizards')
    await row(1).locator('[data-voice-pending="quantity"]').waitFor()
    await row(1).locator('[data-voice-pending="printing"]').getByText('1st Edition Holofoil Shadowless').waitFor()
    await page.clock.runFor(4_200)
    await row(1).locator('[data-voice-pending]').first().waitFor({ state: 'detached' })
    assert.equal((await row(1).locator('.tabular-nums').textContent())?.trim(), '2')

    // A known one-letter card name reaches back instead of falling through to
    // the most recent scan; absent names are refused outright.
    await harness(page, 'land', 'cap-n', 'N')
    await until(async () => (await rows.count()) === 4, 'the N row lands')
    await say(page, 'N reverse holo')
    await row(3).locator('[data-voice-pending="printing"]').waitFor()
    assert.equal(await row(2).locator('[data-voice-pending]').count(), 0)
    await row(3).getByRole('button', { name: 'Cancel voice change: Reverse Holofoil' }).click()
    await harness(page, 'removeRow', 'cap-n')
    await until(async () => (await rows.count()) === 3, 'the N row is removed')
    await say(page, 'N reverse holo')
    await page.locator('[data-voice-caption="refused"]').getByText('Couldn’t find “n” in your scans').waitFor()
    assert.equal(await page.locator('[data-voice-pending]').count(), 0)
    await say(page, 'the Seel is a holo')
    await page.locator('[data-voice-caption="refused"]').getByText('Couldn’t find “seel” in your scans').waitFor()
    assert.equal(await page.locator('[data-voice-pending]').count(), 0)

    const listBeforeRefusals = await rows.allTextContents()
    for (const heard of ['1.5 copies', '.5 copies', 'make it .5', '.5 reverse holos', '5. copies', '1-2 copies', 'twenty 2 copies']) {
      await say(page, heard, true, ['one copy'])
      await page.locator('[data-voice-caption="refused"]').getByText('I didn’t catch the count. Say 1 to 99').waitFor()
      assert.equal(await page.locator('[data-voice-pending]').count(), 0)
      assert.deepEqual(await rows.allTextContents(), listBeforeRefusals)
      if (heard === '.5 copies') await page.screenshot({ path: path.join(outputDir, `${name}-invalid-count.png`) })
    }
    for (const heard of ['this one is two copies and that one is a holo', 'this one is two copies and that one is normal', 'remove this one and that one']) {
      await say(page, heard, true, ['two copies'])
      await page.locator('[data-voice-caption="refused"]').getByText('Which card did you mean? Say its full name or tap it in the tray').waitFor()
      assert.equal(await page.locator('[data-voice-pending]').count(), 0)
      assert.deepEqual(await rows.allTextContents(), listBeforeRefusals)
      if (heard.endsWith('normal')) await page.screenshot({ path: path.join(outputDir, `${name}-two-cards.png`) })
      await page.clock.runFor(4_200)
      assert.deepEqual(await rows.allTextContents(), listBeforeRefusals)
    }

    // Numeric name aliases reserve their whole identity. Once the shorter
    // name is also scanned, either recognizer ordering must refuse the guess.
    await harness(page, 'land', 'cap-p2', 'Porygon2')
    await until(async () => (await rows.count()) === 4, 'Porygon2 lands')
    for (const heard of ['Porygon2 reverse holo', 'Porygon 2 reverse holo', 'Porygon two reverse holo', 'Porygon 2, reverse holo']) {
      await say(page, heard)
      await row(3).locator('[data-voice-pending="printing"]').waitFor()
      assert.equal(await row(3).locator('[data-voice-pending="quantity"]').count(), 0)
      await row(3).getByRole('button', { name: 'Cancel voice change: Reverse Holofoil' }).click()
    }
    await harness(page, 'land', 'cap-p', 'Porygon')
    await until(async () => (await rows.count()) === 5, 'Porygon lands')
    const beforeNumericName = await rows.allTextContents()
    for (const alternatives of [
      ['Porygon two reverse holo', 'Porygon2 reverse holo'],
      ['Porygon2 reverse holo', 'Porygon two reverse holo'],
      ['Porygon 2 reverse holo', 'Porygon2 reverse holo'],
      ['Porygon 2, reverse holo', 'Porygon2 reverse holo'],
    ]) {
      await say(page, alternatives[0], true, alternatives.slice(1))
      await page.locator('[data-voice-caption="refused"]').getByText('Which card did you mean? Say its full name or tap it in the tray').waitFor()
      assert.equal(await page.locator('[data-voice-pending]').count(), 0)
      assert.deepEqual(await rows.allTextContents(), beforeNumericName)
      await page.clock.runFor(4_200)
      assert.deepEqual(await rows.allTextContents(), beforeNumericName)
    }
    await harness(page, 'removeRow', 'cap-p2')
    await harness(page, 'removeRow', 'cap-p')
    await until(async () => (await rows.count()) === 3, 'numeric-name fixtures are removed')

    // Named targets are pinned when the utterance starts. A newer duplicate
    // arriving before the final result cannot steal the command.
    await say(page, 'Venonat reverse holo', false)
    await page.locator('[data-voice-interim]').waitFor()
    await harness(page, 'land', 'cap-newer-venonat', 'Venonat')
    await until(async () => (await rows.count()) === 4, 'the newer Venonat row lands during speech')
    await say(page, 'Venonat reverse holo', true)
    await row(2).locator('[data-voice-pending="printing"]').waitFor()
    assert.equal(await row(3).locator('[data-voice-pending]').count(), 0)
    await row(2).getByRole('button', { name: 'Cancel voice change: Reverse Holofoil' }).click()
    await harness(page, 'removeRow', 'cap-newer-venonat')
    await until(async () => (await rows.count()) === 3, 'the temporary duplicate row is removed')

    // Tap a pending chip away: nothing happens to the row.
    await say(page, 'normal')
    await row(2).locator('[data-voice-pending="printing"]').waitFor()
    await row(2).getByRole('button', { name: 'Cancel voice change: Normal' }).click()
    await page.clock.runFor(5_000)
    assert.equal((await row(2).locator('[data-printing="resolved"]').textContent())?.trim(), 'Reverse Holofoil')

    // Conversation is shown dimmed and does nothing.
    await say(page, 'I still need to find a reverse holo of this')
    await page.locator('[data-voice-caption="ignored"]').waitFor()
    assert.equal(await page.locator('[data-voice-pending]').count(), 0)
    await checkTranscriptReport(page, 'I still need to find a reverse holo of this')

    // Remove: struck through with Keep, then gone, then Undo puts it back where
    // it was — even with a newer command pending on another card, which that
    // Undo must leave alone.
    await say(page, 'no, remove it')
    await page.locator('[data-voice-removing]').waitFor()
    await page.screenshot({ path: path.join(outputDir, `${name}-removing.png`) })
    overflow = Math.max(overflow, await overflowAt())
    await page.clock.runFor(3_000)
    await say(page, 'exeggcute times two')
    await row(0).locator('[data-voice-pending="quantity"]').waitFor()
    await page.clock.runFor(2_200)
    await page.locator('[data-voice-removing]').waitFor({ state: 'detached' })
    assert.deepEqual(await page.locator('[data-entry-state] .fe-name').allTextContents(), ['Exeggcute', 'Charizard'])
    await page.locator('[data-voice-caption="done"]').getByRole('button', { name: 'Undo' }).click()
    assert.deepEqual(await page.locator('[data-entry-state] .fe-name').allTextContents(), ['Exeggcute', 'Charizard', 'Venonat'])
    assert.equal(await row(0).locator('[data-voice-pending="quantity"]').count(), 1, 'the newer command on Exeggcute is untouched')
    assert.deepEqual(await page.evaluate('window.harness.restored'), ['cap-3'], 'a restored row asks for its printings again')
    await row(0).getByRole('button', { name: 'Cancel voice change: × 2' }).click()
    // "Undo" by voice walks back the next applied change: Charizard's count.
    await say(page, 'undo')
    await page.clock.runFor(100)
    assert.equal((await row(1).locator('.tabular-nums').textContent())?.trim(), '1')

    // A command about a card still being identified waits for its row.
    await harness(page, 'setLast', 'cap-4')
    await harness(page, 'setInFlight', 'cap-4')
    await say(page, 'reverse holo')
    await page.clock.runFor(1_000)
    assert.equal(await page.locator('[data-voice-pending]').count(), 0, 'no row yet, so no chip yet')
    await harness(page, 'land', 'cap-4', 'Venonat')
    await harness(page, 'setInFlight', null)
    await row(3).locator('[data-voice-pending="printing"]').waitFor()
    await page.clock.runFor(4_300)
    assert.equal((await row(3).locator('[data-printing="resolved"]').textContent())?.trim(), 'Reverse Holofoil')

    // Silent death after interim words: a replacement session must not leave
    // abandoned text covering later action receipts.
    await say(page, 'maybe', false)
    await page.locator('[data-voice-interim]').waitFor()
    const beforeDeath = await speech(page)
    await page.clock.runFor(20_100)
    const afterDeath = await speech(page)
    assert.equal(afterDeath.sessions, beforeDeath.sessions + 1, 'watchdog opened a new session')
    assert.equal(afterDeath.aborts, beforeDeath.aborts + 1, 'and aborted the dead one')
    await page.locator('[data-voice-interim]').waitFor({ state: 'detached' })
    await drive(page, 'open')

    // Chrome: a session ends after an utterance and is re-armed.
    await drive(page, 'end')
    await page.clock.runFor(300)
    assert.equal((await speech(page)).sessions, afterDeath.sessions + 1)
    await drive(page, 'open')

    // Hidden page: the microphone stops; shown again: it resumes.
    await page.evaluate(visibility('hidden'))
    assert.equal((await speech(page)).live, false)
    const startsHidden = (await speech(page)).starts
    await page.evaluate(visibility('visible'))
    assert.equal((await speech(page)).starts, startsHidden + 1)
    await drive(page, 'open')

    // Leaving the scan step: stops listening and applies what is pending.
    await say(page, 'three of those')
    await row(3).locator('[data-voice-pending="quantity"]').waitFor()
    await harness(page, 'setEnabled', false)
    await row(3).locator('[data-voice-pending]').waitFor({ state: 'detached' })
    assert.equal((await row(3).locator('.tabular-nums').textContent())?.trim(), '3')
    assert.equal((await speech(page)).live, false)
    // Back on the scan step while the page is hidden (a commit finishing after
    // the reader switched away): no microphone until the page is shown.
    await page.evaluate(visibility('hidden'))
    const startsBack = (await speech(page)).starts
    await harness(page, 'setEnabled', true)
    await page.waitForTimeout(300)
    assert.equal((await speech(page)).starts, startsBack, 'no session while hidden')
    await page.evaluate(visibility('visible'))
    await until(async () => (await speech(page)).live, 'shown again on the scan step, listening resumes')
    await drive(page, 'open')

    // If a printing command's row lands unidentified, it is dropped and kept
    // as a Verify warning even after manual identification/editing, a later
    // successful voice change, and undo. The caption can expire independently.
    await harness(page, 'setLast', 'cap-unidentified')
    await harness(page, 'setInFlight', 'cap-unidentified')
    await say(page, 'reverse holo')
    await harness(page, 'landUnidentified', 'cap-unidentified')
    await until(async () => (await rows.count()) === 5, 'the unidentified scan row lands')
    await harness(page, 'setInFlight', null)
    await page.clock.runFor(200)
    await page.locator('[data-voice-caption="refused"]').waitFor()
    await page.getByText('Identify that scan first — tap it in the tray').waitFor()
    await harness(page, 'identify', 'cap-unidentified', 'Venonat')
    await harness(page, 'editRow', 'cap-unidentified', 2, 21)
    await page.clock.runFor(4_600)
    await page.locator('[data-voice-caption="refused"]').waitFor({ state: 'detached' })
    await say(page, 'reverse holo')
    await row(4).locator('[data-voice-pending="printing"]').waitFor()
    await page.clock.runFor(4_200)
    assert.equal((await row(4).locator('[data-printing="resolved"]').textContent())?.trim(), 'Reverse Holofoil')
    await say(page, 'undo')
    await page.clock.runFor(100)
    assert.equal((await row(4).locator('[data-printing="resolved"]').textContent())?.trim(), 'Normal')
    await harness(page, 'enterVerify')
    const unidentifiedWarning = page.getByRole('alert').getByText('Voice change not applied')
    await unidentifiedWarning.waitFor()
    await page.getByText('Identify that scan first — tap it in the tray').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Continue without the voice change' }).click()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isEnabled(), true)
    await harness(page, 'setEnabled', true)
    await until(async () => (await speech(page)).live, 'voice resumes after acknowledging the unidentified scan')
    await drive(page, 'open')

    // A printing whose options have not loaded must remain visible on Verify.
    // The default may still be present, so Add stays blocked until the reader
    // explicitly chooses to continue with the printings shown.
    await harness(page, 'setLast', 'cap-4')
    await harness(page, 'setVariantsLoaded', 'cap-4', false)
    await say(page, 'normal')
    await row(3).locator('[data-voice-pending="printing"]').waitFor()
    await harness(page, 'enterVerify')
    const warning = page.getByRole('alert').getByText('Voice change not applied')
    await warning.waitFor()
    await page.getByText('Couldn’t load Venonat’s printings').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isDisabled(), true)
    await page.screenshot({ path: path.join(outputDir, `${name}-verify-warning.png`) })
    await page.getByRole('button', { name: 'Continue without the voice change' }).click()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isEnabled(), true)
    await page.screenshot({ path: path.join(outputDir, `${name}-verify-acknowledged.png`) })
    await harness(page, 'setVariantsLoaded', 'cap-4', true)
    await harness(page, 'setEnabled', true)
    await until(async () => (await speech(page)).live, 'voice resumes after returning from Verify')
    await drive(page, 'open')

    // Words still arriving when Verify opens are not a completed command.
    // Preserve a warning after clearing the camera caption and block Add until
    // the reader acknowledges it. Exercise both the explicit Verify callback
    // and the state-change path that leaves the scan step directly.
    await say(page, 'reverse holo', false)
    await page.locator('[data-voice-interim]').waitFor()
    await harness(page, 'enterVerify')
    await page.getByText('Speech ended before the voice command was finished. Check your cards before adding.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Continue without the voice change' }).click()
    await harness(page, 'setEnabled', true)
    await until(async () => (await speech(page)).live, 'voice resumes after acknowledging unfinished speech')
    await drive(page, 'open')

    await say(page, 'reverse holo', false)
    await page.locator('[data-voice-interim]').waitFor()
    await harness(page, 'setEnabled', false)
    await page.getByText('Speech ended before the voice command was finished. Check your cards before adding.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Continue without the voice change' }).click()
    await harness(page, 'setEnabled', true)
    await until(async () => (await speech(page)).live, 'voice resumes after direct scan-step exit acknowledgement')
    await drive(page, 'open')
    await harness(page, 'setLast', 'cap-4')

    // A command for an in-flight capture cannot be allowed to disappear at
    // Verify just because its row has not landed yet.
    await harness(page, 'setLast', 'cap-5')
    await harness(page, 'setInFlight', 'cap-5')
    await say(page, 'reverse holo')
    await page.locator('[data-voice-caption="heard"]').waitFor()
    await harness(page, 'enterVerify')
    await page.getByRole('alert').getByText('That scan was not in the tray yet. Its voice change was not applied.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Add cards' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Continue without the voice change' }).click()
    await harness(page, 'setInFlight', null)
    await harness(page, 'setLast', 'cap-4')
    await harness(page, 'setEnabled', true)
    await until(async () => (await speech(page)).live, 'voice resumes after in-flight warning')
    await drive(page, 'open')

    // Many distinct failed commands must remain reviewable without pushing
    // the acknowledgement or Add below the clipped Verify panel.
    const rowsBeforeManyWarnings = await rows.count()
    for (let i = 0; i < 20; i++) {
      const id = `cap-warning-${i}`
      await harness(page, 'setLast', id)
      await harness(page, 'setInFlight', id)
      await say(page, 'reverse holo')
      await harness(page, 'landUnidentified', id)
      await until(async () => (await rows.count()) === rowsBeforeManyWarnings + i + 1, `failed scan ${i + 1} lands`)
      await harness(page, 'setInFlight', null)
      await page.clock.runFor(220)
    }
    await harness(page, 'enterVerify')
    const warningList = page.locator('[data-voice-warning-list]')
    await until(async () => (await page.locator('[data-voice-warning]').count()) === 20, 'all twenty Verify warnings render')
    const acknowledge = page.getByRole('button', { name: 'Continue without the voice change' })
    const addCards = page.getByRole('button', { name: 'Add cards' })
    const warningLayout = await page.evaluate(`(() => {
      const list = document.querySelector('[data-voice-warning-list]')
      const alert = list.closest('[role="alert"]')
      const title = alert.querySelector('p')
      const ack = [...alert.querySelectorAll('button')].find((b) => b.textContent?.includes('Continue without'))
      const add = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Add cards'))
      const within = (el) => {
        const r = el.getBoundingClientRect()
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
      }
      return {
        scrollable: list.scrollHeight > list.clientHeight,
        titleVisible: within(title), acknowledgeVisible: within(ack), addVisible: within(add),
        alertHeight: alert.getBoundingClientRect().height,
        listHeight: list.clientHeight,
      }
    })()`)
    assert.equal(warningLayout.scrollable, true, `${name}: warning details must scroll`)
    assert.equal(warningLayout.titleVisible, true, `${name}: warning title must remain visible`)
    assert.equal(warningLayout.acknowledgeVisible, true, `${name}: acknowledgement must remain visible`)
    assert.equal(warningLayout.addVisible, true, `${name}: Add must remain visible`)
    assert.equal(await addCards.isDisabled(), true)
    await page.screenshot({ path: path.join(outputDir, `${name}-many-warnings.png`) })
    await warningList.evaluate((el) => { el.scrollTop = el.scrollHeight })
    assert.ok(await warningList.evaluate((el) => el.scrollTop > 0), `${name}: warning details can scroll to the last failure`)
    await acknowledge.click()
    assert.equal(await addCards.isEnabled(), true)
    await harness(page, 'setEnabled', true)
    await until(async () => (await speech(page)).live, 'voice resumes after many-warning acknowledgement')
    await drive(page, 'open')

    // An engine that ends every session at once is given up on, and says why.
    for (let i = 0; i < 4; i++) { await fail(page, 'network'); await page.clock.runFor(300) }
    await page.locator('[data-voice-caption="error"]').getByText('needs a network connection', { exact: false }).waitFor()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')

    // Unmount: nothing left listening, nothing restarts.
    await toggle.click()
    await drive(page, 'open')
    await harness(page, 'unmount')
    await until(async () => !(await speech(page)).live, 'unmounting aborts the session')
    const atUnmount = await speech(page)
    await page.clock.runFor(30_000)
    assert.equal((await speech(page)).starts, atUnmount.starts)

    assert.ok(overflow <= 0, `${name} overflow ${overflow}`)
    assert.equal(external, 0)
    results[name] = { viewport: { width, height }, externalRequests: external, noHorizontalOverflow: true, primerBeforeRecognizer: true, pendingThenApplied: true, namedTarget: true, cancel: true, chatterIgnored: true, removeKeepUndo: true, voiceUndo: true, commandWaitsForRow: true, watchdog: true, chromeRearm: true, visibility: true, leaveStepSettles: true, manyWarnings: warningLayout, fastFailStops: true, unmountStops: true }
    await page.close()
  }

  // A refusal before the microphone ever opened reads as blocked, with help.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await page.addInitScript({ content: installFakeSpeech })
  await page.addInitScript({ content: "localStorage.setItem('deckpal.scan.voicePrimer.v1', '1')" })
  await page.goto(origin)
  await page.getByRole('button', { name: 'Voice commands' }).click()
  await fail(page, 'not-allowed')
  await page.locator('[data-voice-status="denied"]').waitFor()
  await page.locator('[data-voice-caption="denied"]').waitFor()
  await page.screenshot({ path: path.join(outputDir, 'mobile-denied.png') })
  results.denied = true
  await page.close()

  await writeFile(path.join(outputDir, 'browser-proof.json'), JSON.stringify({ status: 'passed', generatedAt: new Date().toISOString(), results }, null, 2) + '\n')
  console.log('PASS scanner voice Chromium proof at 1440 and 390')
} finally {
  await browser?.close()
  await server.close()
}
