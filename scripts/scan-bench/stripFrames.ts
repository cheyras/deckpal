// MORE FRAMES OF ONE CAPTURE, for the strip vote's bench (bench.ts --strip-frames).
//
// The real-crop datasets hold ONE frame per capture: the field telemetry keeps
// the capture crop, not the frames around it. The device's strip re-read
// (`apps/web/src/scan/ui/stripReread.ts`) reads later frames of the same card,
// so the bench needs something to stand in for them. Two stand-ins, and neither
// is the real thing:
//
//   jitter:K:SIGMA   K re-warps of the capture crop itself, each with its four
//                    corners moved by N(0, SIGMA) px — the detector's quad noise
//                    between two frames of a card held still (2-10 px at the
//                    canonical 416, video/README.md) — re-encoded at the
//                    capture's JPEG q85. Same blur, same glare, same focus as
//                    the capture: frames this CORRELATED are the hard case for a
//                    vote (a wrong read off the capture's pixels can repeat), so
//                    this is the precision stress test. It under-states gains: a
//                    real later frame is also a new draw of the focus and motion.
//   siblings:K       up to K other rows of the same physical card in the same
//                    dataset (synth.py's variants: independent draws of blur,
//                    glare, exposure and quad error). An optimistic bound: real
//                    consecutive frames are not that independent.
import crypto from 'node:crypto'

import sharp from 'sharp'

import { CAPTURE_QUALITY, rectifyImageData } from '../../apps/web/src/scan/engine/rectify.js'
import type { Quad } from '../../apps/web/src/scan/engine/contract.js'

export type StripFramesMode = { kind: 'jitter'; k: number; sigma: number } | { kind: 'siblings'; k: number }

export function parseStripFrames(s: string | undefined): StripFramesMode | null {
  if (!s) return null
  const [kind, a, b] = s.split(':')
  if (kind === 'jitter') return { kind, k: Number(a ?? 4), sigma: Number(b ?? 4) }
  if (kind === 'siblings') return { kind, k: Number(a ?? 4) }
  throw new Error(`--strip-frames wants jitter:K:SIGMA or siblings:K, got ${s}`)
}

/** A seeded normal: the frames of one row are the same on every run. */
function gaussian(seed: string): () => number {
  let counter = 0
  return () => {
    const h = crypto.createHash('sha256').update(`${seed}:${counter++}`).digest()
    const u1 = (h.readUInt32BE(0) + 1) / 4294967297
    const u2 = h.readUInt32BE(4) / 4294967296
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
  }
}

/** K jittered re-warps of a capture JPEG, as JPEG q85 at the capture's size. */
export async function jitterFrames(jpeg: Buffer, seed: string, k: number, sigma: number): Promise<Buffer[]> {
  const { data, info } = await sharp(jpeg).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const src = { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) }
  const W = info.width
  const H = info.height
  const out: Buffer[] = []
  for (let i = 0; i < k; i++) {
    const n = gaussian(`${seed}:${i}`)
    const quad: Quad = [
      [0 + n() * sigma, 0 + n() * sigma],
      [W - 1 + n() * sigma, 0 + n() * sigma],
      [W - 1 + n() * sigma, H - 1 + n() * sigma],
      [0 + n() * sigma, H - 1 + n() * sigma],
    ]
    const px = rectifyImageData(src, quad, W, H)
    if (!px) continue
    out.push(
      await sharp(Buffer.from(px.data.buffer, px.data.byteOffset, px.data.byteLength), { raw: { width: px.width, height: px.height, channels: 4 } })
        .removeAlpha()
        .jpeg({ quality: Math.round(CAPTURE_QUALITY * 100) })
        .toBuffer(),
    )
  }
  return out
}
