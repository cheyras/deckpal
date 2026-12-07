/**
 * Resolve once the page has stopped fetching: `load` has fired, NOTHING is in
 * flight, and nothing has finished for `quietMs` — or after `maxMs`, so a page
 * that never goes quiet still gets the work, just last.
 *
 * WHY `load` IS NOT ENOUGH HERE. In this SPA `load` fires when the shell is up,
 * roughly two seconds before the page's own data and art have even been asked
 * for. Measured on a throttled phone profile (2026-12-06 perf pass), the Deck-E
 * warm that waited for `load` + idle downloaded ~545 kB of character assets in
 * the middle of a set page's card art, on the same slow link. "After the page"
 * has to mean after the page's bytes, which only the network can tell us.
 *
 * WHY RESOURCE TIMING ALONE IS NOT ENOUGH EITHER (Astra, PR #445). A resource
 * timing entry is delivered when a request ENDS. A single 4-second download
 * with nothing else finishing around it looks exactly like silence, and the
 * window would close in the middle of it. So requests are also counted while
 * they are open: `fetch` and `XMLHttpRequest` are wrapped for as long as the
 * watcher lives (restored after), and card art is covered by counting the
 * images on or near the screen that have not finished. The quiet window only
 * starts once that count is zero.
 */
export interface QuietEnv {
  now(): number
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
  /** Call `fn` when `load` has fired (at once if it already has); returns an unsubscribe. */
  onLoad(fn: () => void): () => void
  /** Call `fn` with each finished request's end time; returns a disconnect. */
  observeFinished(fn: (end: number) => void): () => void
  /** Hook request starts and ends (fetch, XHR); returns an unhook. */
  trackRequests(onStart: () => void, onEnd: () => void): () => void
  /** Requests the hooks cannot see that are still loading (on-screen images). */
  pendingElsewhere(): number
}

export function quietWatcher(
  env: QuietEnv,
  { quietMs = 1500, maxMs = 15000 }: { quietMs?: number; maxMs?: number } = {},
): { promise: Promise<void>; cancel: () => void } {
  let cancel = () => {}
  const promise = new Promise<void>((resolve) => {
    const started = env.now()
    let last = env.now()
    let open = 0
    let timer: number | undefined
    let done = false
    const teardown: Array<() => void> = []
    const stop = () => {
      done = true
      if (timer !== undefined) env.clearTimeout(timer)
      for (const t of teardown.splice(0)) t()
    }
    const finish = () => {
      if (done) return
      stop()
      resolve()
    }
    cancel = stop
    const check = () => {
      if (done) return
      const now = env.now()
      if (now - started >= maxMs) return finish()
      if (open > 0 || env.pendingElsewhere() > 0) {
        // Something is still downloading: the window has not started yet.
        last = now
        timer = env.setTimeout(check, Math.min(250, quietMs))
        return
      }
      const quietFor = now - last
      if (quietFor >= quietMs) return finish()
      timer = env.setTimeout(check, Math.max(50, quietMs - quietFor))
    }
    // Requests are counted from the start, not from `load`: one that opens
    // before `load` and is still open after it has to hold the window too.
    teardown.push(env.trackRequests(
      () => { open++; last = env.now() },
      () => { open = Math.max(0, open - 1); last = env.now() },
    ))
    teardown.push(env.onLoad(() => {
      if (done) return
      last = env.now()
      teardown.push(env.observeFinished((end) => { last = Math.max(last, end, env.now()) }))
      check()
    }))
  })
  return { promise, cancel: () => cancel() }
}

/** On or within one screen of the viewport and not finished — the art a page is loading now. */
function pendingImages(): number {
  let n = 0
  const margin = window.innerHeight
  for (const img of Array.from(document.images)) {
    if (img.complete) continue
    const r = img.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) continue
    if (r.bottom < -margin || r.top > window.innerHeight + margin) continue
    n++
  }
  return n
}

function browserEnv(): QuietEnv {
  return {
    now: () => performance.now(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    onLoad(fn) {
      if (document.readyState === 'complete') {
        fn()
        return () => {}
      }
      window.addEventListener('load', fn, { once: true })
      return () => window.removeEventListener('load', fn)
    },
    observeFinished(fn) {
      try {
        const o = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) fn((e as PerformanceResourceTiming).responseEnd || e.startTime)
        })
        o.observe({ type: 'resource', buffered: false })
        return () => o.disconnect()
      } catch {
        return () => {}
      }
    },
    trackRequests(onStart, onEnd) {
      const realFetch = window.fetch
      const wrapped: typeof fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
        onStart()
        let p: Promise<Response>
        try {
          p = realFetch.apply(this, args)
        } catch (err) {
          onEnd()
          throw err
        }
        // The body may still be streaming when the promise resolves; the
        // resource entry for it resets the window when it truly ends.
        return p.finally(onEnd)
      }
      window.fetch = wrapped
      const proto = XMLHttpRequest.prototype
      const realSend = proto.send
      const wrappedSend = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
        onStart()
        this.addEventListener('loadend', onEnd, { once: true })
        return realSend.apply(this, args)
      }
      proto.send = wrappedSend
      return () => {
        // Only undo what is still ours: someone wrapping after us keeps theirs.
        if (window.fetch === wrapped) window.fetch = realFetch
        if (proto.send === wrappedSend) proto.send = realSend
      }
    },
    pendingElsewhere: pendingImages,
  }
}

export function whenPageQuiet(
  opts: { quietMs?: number; maxMs?: number } = {},
): { promise: Promise<void>; cancel: () => void } {
  if (typeof window === 'undefined') return { promise: Promise.resolve(), cancel: () => {} }
  return quietWatcher(browserEnv(), opts)
}
