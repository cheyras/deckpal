// THE PROCESSING QUEUE: at most MAX_CONCURRENT_PROCESSING captures are being
// identified at once (owner request 2026-12-06).
//
// "When we capture, it's literally just getting the photo." The shutter, the
// flash and the flight to the tray happen at once, as before. What waits is the
// WORK on a capture: the identify upload, the on-device read, the image rung and
// the resolve. With a whole stack flipped quickly that work ran for every card at
// once, and the camera got "a little bit choppy ... when there's a whole bunch
// of cards processing". So captures past the cap wait here, first in first out,
// and start as slots free up.
//
// THE CLOCKS START AT DEQUEUE. Every per-capture deadline and fuse (the
// identify timeout, the identity backstop, the read and embed budgets) is made
// inside the `start` callback, so a capture that waited its turn is not timed
// out for having waited. Scan.tsx's race is that callback.
//
// A slot is held until the promise `start` returns settles (success or
// failure), or until `cancel` gives it back early (the backstop fired, the
// capture was discarded). Releasing is idempotent.

/** How many captures may be processing at once. The one number to change. */
export const MAX_CONCURRENT_PROCESSING = 2

export type ProcessingState = 'queued' | 'running'

export interface ProcessingQueue {
  /**
   * Queue a capture's processing. `start` is called (with the time it started)
   * as soon as a slot is free, which may be at once; the slot is held until the
   * promise it returns settles. Submitting an id already queued or running does
   * nothing.
   */
  submit(id: string, start: (startedAt: number) => Promise<unknown> | void): void
  /**
   * Let go of a capture: a queued one never starts, a running one gives its slot
   * back now (its work may still finish, but it no longer counts). Returns what
   * it was, or null if the queue did not know it.
   */
  cancel(id: string): ProcessingState | null
  /** Whether a capture is waiting, running, or unknown to the queue (null: never submitted, or finished). */
  state(id: string): ProcessingState | null
  /** Forget every waiting capture (the scanner is closing). Running ones finish on their own. */
  clear(): void
  readonly running: number
  readonly waiting: number
}

export interface ProcessingQueueOptions {
  limit?: number
  /** Told when a capture starts waiting, starts running, or is done (finished or cancelled). */
  onChange?: (id: string, state: ProcessingState | 'done') => void
  now?: () => number
}

export function createProcessingQueue(opts: ProcessingQueueOptions = {}): ProcessingQueue {
  const limit = Math.max(1, Math.floor(opts.limit ?? MAX_CONCURRENT_PROCESSING))
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  const waiting: { id: string; start: (startedAt: number) => Promise<unknown> | void }[] = []
  const running = new Set<string>()

  const finish = (id: string) => {
    if (!running.delete(id)) return
    opts.onChange?.(id, 'done')
    pump()
  }

  const pump = () => {
    while (running.size < limit && waiting.length > 0) {
      const next = waiting.shift()!
      running.add(next.id)
      opts.onChange?.(next.id, 'running')
      let p: Promise<unknown> | void
      try {
        p = next.start(now())
      } catch {
        finish(next.id)
        continue
      }
      Promise.resolve(p).then(
        () => finish(next.id),
        () => finish(next.id),
      )
    }
  }

  return {
    submit(id, start) {
      if (running.has(id) || waiting.some((w) => w.id === id)) return
      waiting.push({ id, start })
      if (running.size >= limit) opts.onChange?.(id, 'queued')
      pump()
    },
    cancel(id) {
      const i = waiting.findIndex((w) => w.id === id)
      if (i >= 0) {
        waiting.splice(i, 1)
        opts.onChange?.(id, 'done')
        return 'queued'
      }
      if (running.has(id)) {
        finish(id)
        return 'running'
      }
      return null
    },
    state(id) {
      if (running.has(id)) return 'running'
      return waiting.some((w) => w.id === id) ? 'queued' : null
    },
    clear() {
      waiting.length = 0
    },
    get running() {
      return running.size
    },
    get waiting() {
      return waiting.length
    },
  }
}
