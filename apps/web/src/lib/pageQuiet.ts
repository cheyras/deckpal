/**
 * Resolve once the page has stopped fetching: `load` has fired AND no resource
 * (script, fetch, image, font) has started or finished for `quietMs` — or after
 * `maxMs`, so a page that never goes quiet still gets the work, just last.
 *
 * WHY `load` IS NOT ENOUGH HERE. In this SPA `load` fires when the shell is up,
 * roughly two seconds before the page's own data and art have even been asked
 * for. Measured on a throttled phone profile (2026-12-06 perf pass), the Deck-E
 * warm that waited for `load` + idle downloaded ~545 kB of character assets in
 * the middle of a set page's card art, on the same slow link. "After the page"
 * has to mean after the page's bytes, which only the network can tell us.
 *
 * Feature-detected: without PerformanceObserver it degrades to `load` + quietMs.
 */
export function whenPageQuiet(
  { quietMs = 1500, maxMs = 15000 }: { quietMs?: number; maxMs?: number } = {},
): { promise: Promise<void>; cancel: () => void } {
  let cancel = () => {}
  const promise = new Promise<void>((resolve) => {
    if (typeof window === 'undefined') {
      resolve()
      return
    }
    const started = performance.now()
    let last = performance.now()
    let observer: PerformanceObserver | null = null
    let timer: number | undefined
    let done = false
    const finish = () => {
      if (done) return
      done = true
      observer?.disconnect()
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('load', begin)
      resolve()
    }
    cancel = () => {
      done = true
      observer?.disconnect()
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('load', begin)
    }
    const check = () => {
      if (done) return
      const now = performance.now()
      if (now - started >= maxMs) return finish()
      // Anything still in flight shows up as an entry only when it ENDS, so a
      // long download keeps resetting `last` at its end rather than its start;
      // the quiet window has to cover both.
      const quietFor = now - last
      if (quietFor >= quietMs) return finish()
      timer = window.setTimeout(check, Math.max(50, quietMs - quietFor))
    }
    function begin() {
      if (done) return
      last = performance.now()
      try {
        observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            const end = (e as PerformanceResourceTiming).responseEnd || e.startTime
            last = Math.max(last, end, performance.now())
          }
        })
        observer.observe({ type: 'resource', buffered: false })
      } catch {
        observer = null
      }
      check()
    }
    if (document.readyState === 'complete') begin()
    else window.addEventListener('load', begin, { once: true })
  })
  return { promise, cancel: () => cancel() }
}
