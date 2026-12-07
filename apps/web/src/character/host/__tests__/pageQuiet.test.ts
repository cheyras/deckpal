// Run: node --import tsx --test src/character/host/__tests__/pageQuiet.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { quietWatcher, type QuietEnv } from '../pageQuiet'

/** A hand-cranked clock and network, so "quiet" can be asked about at exact moments. */
function fakeEnv() {
  let t = 0
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let loadFn: (() => void) | null = null
  let finishedFn: ((end: number) => void) | null = null
  let start = () => {}
  let end = () => {}
  let elsewhere = 0
  const env: QuietEnv = {
    now: () => t,
    setTimeout: (fn, ms) => { timers.set(++seq, { at: t + ms, fn }); return seq },
    clearTimeout: (id) => { timers.delete(id) },
    onLoad: (fn) => { loadFn = fn; return () => { loadFn = null } },
    observeFinished: (fn) => { finishedFn = fn; return () => { finishedFn = null } },
    trackRequests: (s, e) => { start = s; end = e; return () => {} },
    pendingElsewhere: () => elsewhere,
  }
  const advance = (ms: number) => {
    const target = t + ms
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > target) break
      t = next[1].at
      timers.delete(next[0])
      next[1].fn()
    }
    t = target
  }
  return {
    env,
    advance,
    load: () => loadFn?.(),
    requestStarts: () => start(),
    requestEnds: () => { end(); finishedFn?.(t) },
    setImagesLoading: (n: number) => { elsewhere = n },
  }
}

const settled = async (p: Promise<void>) => {
  let done = false
  void p.then(() => { done = true })
  await new Promise((r) => setImmediate(r))
  return done
}

describe('whenPageQuiet', () => {
  it('waits for load, then for the quiet window', async () => {
    const f = fakeEnv()
    const { promise } = quietWatcher(f.env, { quietMs: 1500, maxMs: 15000 })
    f.advance(5000)
    assert.equal(await settled(promise), false, 'nothing before load')
    f.load()
    f.advance(1400)
    assert.equal(await settled(promise), false)
    f.advance(200)
    assert.equal(await settled(promise), true)
  })

  it('does not call a slow in-flight download "quiet" (Astra, PR #445)', async () => {
    const f = fakeEnv()
    const { promise } = quietWatcher(f.env, { quietMs: 1500, maxMs: 15000 })
    f.load()
    f.advance(100)
    f.requestStarts() // a 4 s download, with nothing else finishing around it
    f.advance(4000)
    assert.equal(await settled(promise), false, 'still downloading is not quiet')
    f.requestEnds()
    f.advance(1400)
    assert.equal(await settled(promise), false, 'the window starts when it ends')
    f.advance(200)
    assert.equal(await settled(promise), true)
  })

  it('a request opened before load still holds the window after it', async () => {
    const f = fakeEnv()
    const { promise } = quietWatcher(f.env, { quietMs: 1500, maxMs: 15000 })
    f.requestStarts()
    f.load()
    f.advance(3000)
    assert.equal(await settled(promise), false)
    f.requestEnds()
    f.advance(1600)
    assert.equal(await settled(promise), true)
  })

  it('on-screen images still loading hold the window', async () => {
    const f = fakeEnv()
    const { promise } = quietWatcher(f.env, { quietMs: 1500, maxMs: 15000 })
    f.setImagesLoading(6)
    f.load()
    f.advance(3000)
    assert.equal(await settled(promise), false)
    f.setImagesLoading(0)
    f.advance(1800)
    assert.equal(await settled(promise), true)
  })

  it('a page that never goes quiet still resolves at maxMs', async () => {
    const f = fakeEnv()
    const { promise } = quietWatcher(f.env, { quietMs: 1500, maxMs: 15000 })
    f.load()
    f.requestStarts()
    f.advance(15300)
    assert.equal(await settled(promise), true)
  })

  it('cancel stops it for good', async () => {
    const f = fakeEnv()
    const { promise, cancel } = quietWatcher(f.env, { quietMs: 1500, maxMs: 15000 })
    f.load()
    cancel()
    f.advance(20000)
    assert.equal(await settled(promise), false)
  })
})
