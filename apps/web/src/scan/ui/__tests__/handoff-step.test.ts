// The courier's step cap (2026-12-05, the scanReviewMotion h-4 jump) and the
// list's own scroll to its top (owner ruling: a new scan always shows it land).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { COURIER_CATCHUP_MS, COURIER_MAX_STEP_PX, flyHome, listScrolledAway, scrollListToTop, scrollToTopMs } from '../handoff'

/** A fake element: only what flyHome writes. */
const fakeEl = () => ({ style: {} as Record<string, string>, querySelector: () => null }) as unknown as HTMLElement

/** A frame clock: each raf callback runs 16 ms after the last. */
function clock() {
  let now = 0
  const queue: FrameRequestCallback[] = []
  const raf = (cb: FrameRequestCallback) => {
    queue.push(cb)
    return queue.length
  }
  const run = async () => {
    for (let i = 0; i < 1000 && queue.length; i++) {
      now += 16
      queue.shift()!(now)
      await Promise.resolve()
    }
  }
  return { raf, run, now: () => now }
}

describe('flyHome step cap', () => {
  it('never moves more than COURIER_MAX_STEP_PX in a frame while its target jumps 300 px, and still lands within 1 px', async () => {
    const c = clock()
    const steps: number[] = []
    let last: { cx: number; cy: number } | null = null
    let ty = 400
    let frames = 0
    const done = flyHome(
      {
        el: fakeEl(),
        from: { left: 0, top: 0, width: 60, height: 84 },
        target: () => {
          frames++
          if (frames === 12) ty = 100 // the list scrolled to its top mid-flight
          return { left: 100, top: ty, width: 40, height: 56 }
        },
        duration: 420,
        onFrame: ({ cx, cy }) => {
          if (last) steps.push(Math.hypot(cx - last.cx, cy - last.cy))
          last = { cx, cy }
        },
      },
      c.raf,
    )
    await c.run()
    const res = await done
    assert.ok(Math.max(...steps) <= COURIER_MAX_STEP_PX + 1e-9, `max step ${Math.max(...steps)}`)
    const end = last as { cx: number; cy: number } | null
    assert.ok(end, 'flew')
    assert.ok(Math.hypot(end.cx - 120, end.cy - 128) <= 1, `landed at ${JSON.stringify(end)}`)
    assert.ok(c.now() <= 420 + COURIER_CATCHUP_MS + 32, `ran ${c.now()} ms`)
    assert.equal(res.clamped, false)
  })

  it('an unhurried flight is not slowed by the cap', async () => {
    const c = clock()
    let lastT = 0
    const done = flyHome(
      { el: fakeEl(), from: { left: 0, top: 0, width: 60, height: 84 }, target: () => ({ left: 0, top: 200, width: 60, height: 84 }), duration: 420, onFrame: ({ t }) => (lastT = t) },
      c.raf,
    )
    await c.run()
    await done
    assert.equal(lastT, 1)
    assert.ok(c.now() <= 420 + 32)
  })
})

describe('the list follow (2026-12-05)', () => {
  it('only a finger on the list holds it; scrolled far down is not "away"', () => {
    const el = { scrollTop: 900, dataset: {} as Record<string, string> } as unknown as HTMLElement
    assert.equal(listScrolledAway(el), false)
    el.dataset.touch = '1'
    assert.equal(listScrolledAway(el), true)
  })

  it('scrolls to 0 within 300 ms, and stops if a finger lands', async () => {
    assert.equal(scrollToTopMs(60), 160)
    assert.equal(scrollToTopMs(6000), 300)
    const c = clock()
    const el = { scrollTop: 600, dataset: {} as Record<string, string> } as unknown as HTMLElement
    const p = scrollListToTop(el, c.raf)
    await c.run()
    await p
    assert.equal(el.scrollTop, 0)
    assert.ok(c.now() <= 300 + 32)

    const c2 = clock()
    const held = { scrollTop: 600, dataset: {} as Record<string, string> } as unknown as HTMLElement
    const p2 = scrollListToTop(held, c2.raf)
    held.dataset.touch = '1'
    await c2.run()
    await p2
    assert.equal(held.scrollTop, 600)
  })
})
