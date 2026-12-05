// Re-run the missed-flip watch (apps/web/src/scan/ui/missedFlip.ts) over a
// finished replay's frames.jsonl, with other thresholds, without replaying the
// video. Every tick's verdict is in the replay's own rows: the lock, the
// presentation state (`st`), the lock's look, and the outcome (`event`: fire,
// watching, settling — the machine had nothing to offer —, busy, far,
// cardback). So the watch sees what it saw on the device-equivalent run.
//
//   node --import tsx scripts/scan-bench/video/missed_resim.ts --run runs/<name> --label <label> [--tuning '{...}'] [videoId ...]
//
// Writes `<run>/<video>/misses-<label>.jsonl` (`{t, miss?, notice?}` per row
// with either), which `missed_flips.py --misses <label>` scores.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMissWatch, type MissTuning } from '../../../apps/web/src/scan/ui/missedFlip'

const args = process.argv.slice(2)
const arg = (k: string, d?: string) => {
  const i = args.indexOf(`--${k}`)
  return i >= 0 ? args[i + 1] : d
}
const run = arg('run')
const label = arg('label', 'resim')!
if (!run) throw new Error('--run runs/<name> is required')
const tuning = JSON.parse(arg('tuning', '{}')!) as Partial<MissTuning>
const flags = new Set(['--run', '--label', '--tuning'])
const vids = args.filter((a, i) => !a.startsWith('--') && !flags.has(args[i - 1] ?? ''))
const root = path.join(process.env.DECKPAL_DATA ?? path.join(os.homedir(), 'deckpal-data'), 'video-bench', run)
const all = vids.length ? vids : fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'frames.jsonl')))

let records = 0
let notices = 0
for (const vid of all) {
  const watch = createMissWatch(tuning)
  const out: string[] = []
  const lines = fs.readFileSync(path.join(root, vid, 'frames.jsonl'), 'utf8').split('\n').filter(Boolean)
  for (const line of lines) {
    const f = JSON.parse(line) as { t: number; locked: number | null; st: 'idle' | 'watching' | 'broken'; look?: string; event?: string }
    const ev = f.event ?? null
    const fired = ev === 'fire'
    const step = watch.observe({
      now: f.t * 1000,
      lockId: f.locked,
      look: f.look ? new Uint8Array(Buffer.from(f.look, 'base64')) : null,
      // A fire tick's row says `watching` (the state after the fire); the watch ignores state on a fire.
      state: f.st,
      candidate: ev === 'settling' || ev === 'watching' || f.locked === null ? null : 'disturbed',
      fired,
      busy: ev === 'busy',
      tooFar: ev === 'far',
      focusWait: false,
      cardBack: ev === 'cardback',
    })
    if (step.miss || step.notice) {
      out.push(JSON.stringify({ t: f.t, ...(step.miss ? { miss: step.miss } : {}), ...(step.notice ? { notice: 1 } : {}) }))
      records += step.miss ? 1 : 0
      notices += step.notice ? 1 : 0
    }
  }
  fs.writeFileSync(path.join(root, vid, `misses-${label}.jsonl`), out.join('\n') + (out.length ? '\n' : ''))
}
console.log(`${label}: ${JSON.stringify(tuning)} -> ${records} records, ${notices} notices over ${all.length} videos`)
