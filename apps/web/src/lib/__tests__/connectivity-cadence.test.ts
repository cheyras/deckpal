// How often the offline banner's reachability probe asks (owner session
// 2026-11-27). The probe is an uncredentialed `GET /api/me`, so every probe is
// a 401 in a network trace; the scan session showed them repeating on /decks and
// /scan. A window focus — which iOS fires every time the page gets the screen
// back — re-asks only when the last answer is stale or was not "reachable", and
// the re-asks while offline back off.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FOCUS_RECHECK_MS, createProbeState, getConnectivity, offlineRetryDelay, shouldProbeOnFocus } from '../connectivity'

test('a focus right after a reachable answer does not probe again', () => {
  assert.equal(shouldProbeOnFocus({ outcome: 'settled', at: 1_000 }, false, 1_000 + 500), false)
  assert.equal(shouldProbeOnFocus({ outcome: 'settled', at: 1_000 }, false, 1_000 + FOCUS_RECHECK_MS - 1), false)
})

test('a focus after the answer has gone stale does', () => {
  assert.equal(shouldProbeOnFocus({ outcome: 'settled', at: 1_000 }, false, 1_000 + FOCUS_RECHECK_MS), true)
})

test('a focus always re-asks after anything short of reachable', () => {
  assert.equal(shouldProbeOnFocus(null, false, 0), true)
  assert.equal(shouldProbeOnFocus({ outcome: 'errored', at: 1_000 }, false, 1_001), true)
  assert.equal(shouldProbeOnFocus({ outcome: 'timed-out', at: 1_000 }, false, 1_001), true)
})

test('never a second probe while one is in flight', () => {
  assert.equal(shouldProbeOnFocus(null, true, 0), false)
  assert.equal(shouldProbeOnFocus({ outcome: 'errored', at: 0 }, true, 99_999), false)
})

test('offline re-probes back off from the old 5s to a minute', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((n) => offlineRetryDelay(n)), [5000, 10000, 20000, 40000, 60000, 60000, 60000])
})

// One answer per page (2026-12-05): the hook's shell remounts on navigation and
// on the session resolving, and each mount used to probe afresh.
test('a remount right after an answer does not probe again; one in flight is shared', async () => {
  let probes = 0
  let release: (o: 'settled') => void = () => {}
  const state = createProbeState(() => { probes += 1; return new Promise((r) => { release = r }) })
  assert.equal(state.shouldAsk(Date.now()), true, 'a fresh page asks')
  const first = state.run()
  // A second mount while the first probe is out: no new probe, it waits on this one.
  assert.equal(state.shouldAsk(Date.now()), false)
  assert.equal(state.inFlight(), first)
  release('settled')
  assert.equal(await first, 'settled')
  assert.equal(state.inFlight(), null)
  // A mount seconds later (back from /auth to /series) does not ask.
  assert.equal(state.shouldAsk(Date.now() + 5_000), false)
  assert.equal(state.shouldAsk(Date.now() + FOCUS_RECHECK_MS + 1), true, 'a stale answer is asked again')
  assert.equal(probes, 1)
})

test('only the latest of overlapping probes lands', async () => {
  const resolvers: ((o: 'settled' | 'errored') => void)[] = []
  const state = createProbeState(() => new Promise((r) => { resolvers.push(r) }))
  const older = state.run()
  const newer = state.run()
  resolvers[1]!('settled')
  resolvers[0]!('errored')
  assert.equal(await newer, 'settled')
  assert.equal(await older, null, 'superseded')
  assert.equal(getConnectivity(), 'online')
})
