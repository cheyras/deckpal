// The processing queue (processingQueue.ts, owner request 2026-12-06): at most
// two captures are identified at once, the rest wait in order, and every
// per-capture clock starts when a capture leaves the queue, not at its shutter.
import { describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createProcessingQueue, MAX_CONCURRENT_PROCESSING, type ProcessingState } from '../processingQueue'
import { IDENTITY_BACKSTOP_MS } from '../deadline'

/** A task the test settles by hand. */
function deferred() {
  let resolve: () => void = () => {}
  let reject: (e: unknown) => void = () => {}
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise<void>((r) => setImmediate(r))

describe('processing queue', () => {
  it('caps concurrent processing at two', () => {
    assert.equal(MAX_CONCURRENT_PROCESSING, 2)
    const q = createProcessingQueue()
    const started: string[] = []
    for (const id of ['a', 'b', 'c', 'd']) q.submit(id, () => { started.push(id); return deferred().promise })
    assert.deepEqual(started, ['a', 'b'])
    assert.equal(q.running, 2)
    assert.equal(q.waiting, 2)
    assert.equal(q.state('a'), 'running')
    assert.equal(q.state('c'), 'queued')
  })

  it('starts waiting captures first in, first out, as slots free up', async () => {
    const q = createProcessingQueue()
    const tasks = new Map<string, ReturnType<typeof deferred>>()
    const started: string[] = []
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const d = deferred()
      tasks.set(id, d)
      q.submit(id, () => { started.push(id); return d.promise })
    }
    tasks.get('b')!.resolve()
    await tick()
    assert.deepEqual(started, ['a', 'b', 'c'])
    tasks.get('a')!.resolve()
    await tick()
    assert.deepEqual(started, ['a', 'b', 'c', 'd'])
    tasks.get('c')!.resolve()
    tasks.get('d')!.resolve()
    await tick()
    assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e'])
  })

  it('releases the slot when processing succeeds', async () => {
    const q = createProcessingQueue()
    const a = deferred()
    q.submit('a', () => a.promise)
    q.submit('b', () => deferred().promise)
    let cStarted = false
    q.submit('c', () => { cStarted = true })
    a.resolve()
    await tick()
    assert.equal(cStarted, true)
    assert.equal(q.state('a'), null)
  })

  it('releases the slot when processing fails, by rejection or by throwing', async () => {
    const q = createProcessingQueue()
    const a = deferred()
    q.submit('a', () => a.promise)
    q.submit('b', () => { throw new Error('boom') })
    // b threw synchronously: its slot is free at once, so c runs now.
    let cStarted = false
    let dStarted = false
    q.submit('c', () => { cStarted = true; return deferred().promise })
    q.submit('d', () => { dStarted = true })
    assert.equal(cStarted, true)
    assert.equal(dStarted, false)
    a.reject(new Error('identify failed'))
    await tick()
    assert.equal(dStarted, true)
  })

  it('a discarded capture never starts if it was waiting, and gives its slot back if it was running', async () => {
    const changes: [string, ProcessingState | 'done'][] = []
    const q = createProcessingQueue({ onChange: (id, s) => changes.push([id, s]) })
    const started: string[] = []
    for (const id of ['a', 'b', 'c', 'd']) q.submit(id, () => { started.push(id); return deferred().promise })
    assert.equal(q.cancel('c'), 'queued')
    assert.equal(q.cancel('a'), 'running')
    // a's slot went to d (c was dropped from the line).
    assert.deepEqual(started, ['a', 'b', 'd'])
    assert.equal(q.cancel('zzz'), null)
    // Released twice is released once.
    assert.equal(q.cancel('a'), null)
    assert.equal(q.running, 2)
    assert.deepEqual(changes, [
      ['a', 'running'],
      ['b', 'running'],
      ['c', 'queued'],
      ['d', 'queued'],
      ['c', 'done'],
      ['a', 'done'],
      ['d', 'running'],
    ])
  })

  it('a running capture that finishes after being cancelled does not free a second slot', async () => {
    const q = createProcessingQueue()
    const a = deferred()
    q.submit('a', () => a.promise)
    q.submit('b', () => deferred().promise)
    const started: string[] = []
    q.submit('c', () => { started.push('c'); return deferred().promise })
    q.submit('d', () => { started.push('d'); return deferred().promise })
    q.cancel('a')
    a.resolve()
    await tick()
    assert.deepEqual(started, ['c'], 'only a’s one slot was released')
  })

  it('the deadline starts when a capture leaves the queue, not at its shutter', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
    try {
      const q = createProcessingQueue({ now: () => Date.now() })
      const fired: Record<string, number> = {}
      const startedAt: Record<string, number> = {}
      const holds = new Map<string, () => void>()
      // Each capture's race, as Scan.tsx makes it: the backstop fuse is armed
      // INSIDE start, and the slot is held until the race ends.
      const race = (id: string) => (at: number) =>
        new Promise<void>((resolve) => {
          startedAt[id] = at
          const fuse = setTimeout(() => {
            fired[id] = Date.now()
            resolve()
          }, IDENTITY_BACKSTOP_MS)
          holds.set(id, () => {
            clearTimeout(fuse)
            resolve()
          })
        })
      // Three captures at the same shutter instant.
      for (const id of ['a', 'b', 'c']) q.submit(id, race(id))
      assert.equal(q.state('c'), 'queued')
      // a and b take 9 s; c has waited 9 s when a finishes.
      mock.timers.tick(9_000)
      holds.get('a')!()
      for (let i = 0; i < 3; i++) await Promise.resolve()
      assert.equal(startedAt.c, 9_000, 'c started at dequeue')
      // At c's shutter + backstop, c must NOT have been fused.
      mock.timers.tick(IDENTITY_BACKSTOP_MS - 9_000)
      assert.equal(fired.c, undefined, 'c did not time out while it waited')
      // b, which started at 0, was fused at the backstop.
      assert.equal(fired.b, IDENTITY_BACKSTOP_MS)
      mock.timers.tick(9_000)
      assert.equal(fired.c, 9_000 + IDENTITY_BACKSTOP_MS, 'c’s fuse runs from its start')
    } finally {
      mock.timers.reset()
    }
  })

  it('clear drops every waiting capture', () => {
    const q = createProcessingQueue()
    const started: string[] = []
    for (const id of ['a', 'b', 'c', 'd']) q.submit(id, () => { started.push(id); return deferred().promise })
    q.clear()
    assert.equal(q.waiting, 0)
    assert.equal(q.state('c'), null)
  })
})
