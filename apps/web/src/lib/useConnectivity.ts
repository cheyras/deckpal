import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import {
  createProbeState,
  deriveOffline,
  getConnectivity,
  offlineRetryDelay,
  subscribeConnectivity,
  type ProbeOutcome,
} from './connectivity'

/** Past this, a hung probe proves nothing — see `connectivity.ts`. */
const PROBE_TIMEOUT_MS = 3000

/**
 * While CONFIRMED offline, re-probe on this cadence rather than waiting for
 * another `online`/`offline`/`focus` event. A transient probe failure (a
 * dropped request, a server blip) with `navigator.onLine` staying `true` the
 * whole time fires none of those three — a focused tab that never loses
 * link-layer connectivity gets no event at all — so without this the banner
 * would show "Offline." forever after one bad request on an otherwise-fine
 * connection (Astra review, 2026-09-26). Self-limiting: only scheduled while
 * `offline` is true, and cancelled the moment a check clears it — never runs
 * at all on the common healthy path, so this is not the polling the rest of
 * this hook deliberately avoids. The FIRST re-probe; each further one waits
 * twice as long, up to a minute (`offlineRetryDelay`).
 */
export const RETRY_WHILE_OFFLINE_MS = 5000

async function probe(): Promise<ProbeOutcome> {
  const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
  try {
    await api.ping(signal)
    return 'settled'
  } catch {
    return signal.aborted ? 'timed-out' : 'errored'
  }
}

/** This page's reachability answer, shared by every mount of the hook. */
const pageProbe = createProbeState(probe)

/**
 * The banner and write gate share the latest probe outcome. A timed-out probe
 * leaves both unknown rather than treating a browser hint as proof.
 *
 * Event-driven on the healthy path — mount, `online`, `offline`, window
 * regaining `focus` — so this costs nothing while the tab sits idle online.
 * A mount or a focus only asks again when the page's last answer is stale or
 * was not "reachable" (`shouldProbeOnFocus`, connectivity.ts): iOS fires
 * `focus` every time the page gets the screen back, the shell remounts on
 * navigation, and each probe is a 401 from `/me` by design.
 * The one exception is a bounded self-retry while CONFIRMED offline (see
 * `RETRY_WHILE_OFFLINE_MS`), backing off and stopping the instant a check
 * clears it. A generation counter drops a superseded probe's result rather
 * than letting a slow one win a race against a newer check — the flap
 * protection: rapid on/off/on only ever lands on the LATEST settled answer.
 */
export function useConnectivity(): boolean {
  const offline = useSyncExternalStore(subscribeConnectivity, () => getConnectivity() === 'offline', () => false)

  useEffect(() => {
    let disposed = false
    let retryTimer: number | null = null
    let offlineAttempt = 0
    const clearRetry = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
        retryTimer = null
      }
    }
    // See RETRY_WHILE_OFFLINE_MS: only self-schedules while confirmed offline,
    // so recovery doesn't depend on another browser event firing. `null` is a
    // superseded probe: the newer one's caller schedules.
    const afterProbe = (outcome: ProbeOutcome | null) => {
      if (disposed || outcome === null) return
      clearRetry()
      if (deriveOffline(outcome)) retryTimer = window.setTimeout(check, offlineRetryDelay(offlineAttempt++, RETRY_WHILE_OFFLINE_MS))
      else offlineAttempt = 0
    }
    function check() {
      void pageProbe.run().then(afterProbe)
    }
    // `online`/`offline` are the browser saying the link changed: always ask.
    const onLinkChange = () => {
      offlineAttempt = 0
      check()
    }
    const onFocus = () => {
      if (pageProbe.shouldAsk(Date.now())) check()
    }
    // A remount (connectivity.ts, "one answer per page") asks only when a focus
    // would; one that finds a probe in flight takes that probe's answer.
    const pending = pageProbe.inFlight()
    if (pageProbe.shouldAsk(Date.now())) check()
    else if (pending) void pending.then(afterProbe)
    window.addEventListener('online', onLinkChange)
    window.addEventListener('offline', onLinkChange)
    window.addEventListener('focus', onFocus)
    return () => {
      disposed = true
      clearRetry()
      window.removeEventListener('online', onLinkChange)
      window.removeEventListener('offline', onLinkChange)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  return offline
}
