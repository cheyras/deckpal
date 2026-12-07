import type { ServerResponse } from 'node:http';
import { publicObjectUrl, type ParsedDerivedCard } from '@deckpal/storage';

/**
 * The derived card tiers, `micro` and `mini` (see DERIVED_TIERS in
 * @deckpal/storage paths.ts): resized on request from the card's STORED `low`
 * object and answered with the bytes, for the CDN to keep.
 *
 * Side-effect free by design. Nothing is written to Storage or the manifest —
 * a derived tier is a pure function of an object we already hold, so caching
 * the answer is the whole of "storing" it. A card whose `low` is not in the
 * bucket yet gets a short-lived 404: the `low` request the same page makes is
 * what fills the bucket (handler.ts), and the next micro after that succeeds.
 * The placeholder WebP is deliberately NOT answered here — a 1 KB grey square
 * blurred up behind a card would be the very pop-in this tier exists to remove.
 *
 * The cache lifetime is long but not `immutable`: `?refresh=tcgdex` can replace
 * a card's art in place, and a week-old blur of the old art is tolerable where a
 * year of it is not.
 */
export const DERIVED_CACHE_CONTROL = 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400';
const MISS_CACHE_CONTROL = 'public, max-age=60';
const FETCH_TIMEOUT_MS = 8000;

type Resize = (input: Buffer, width: number, webpQuality: number) => Promise<Buffer>;

let resizeImpl: Resize | null = null;
async function sharpResize(input: Buffer, width: number, webpQuality: number): Promise<Buffer> {
  // Loaded lazily: the low/high path never pays for libvips.
  const { default: sharp } = await import('sharp');
  return sharp(input, { failOn: 'error' })
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: webpQuality, effort: 4 })
    .toBuffer();
}

/** Test seam: swap the resizer and the source fetch without a network or libvips. */
export function __setDerivedDeps(deps: { resize?: Resize | null; fetch?: typeof fetch | null }): void {
  resizeImpl = deps.resize ?? null;
  fetchImpl = deps.fetch ?? null;
}
let fetchImpl: typeof fetch | null = null;

function miss(res: ServerResponse, status: 404 | 502, reason: string): void {
  res.statusCode = status;
  res.setHeader('Cache-Control', MISS_CACHE_CONTROL);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Image-Reason', reason.slice(0, 120));
  res.end('not found');
}

export async function serveDerivedCard(res: ServerResponse, asset: ParsedDerivedCard, headOnly = false): Promise<void> {
  const started = Date.now();
  const doFetch = fetchImpl ?? fetch;
  let source: Response;
  try {
    source = await doFetch(publicObjectUrl(asset.sourceRelativePath), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    miss(res, 502, `source fetch failed: ${(err as Error).message}`);
    return;
  }
  if (!source.ok) {
    miss(res, 404, `low not stored (${source.status})`);
    return;
  }
  let out: Buffer;
  try {
    const input = Buffer.from(await source.arrayBuffer());
    out = await (resizeImpl ?? sharpResize)(input, asset.width, asset.webpQuality);
  } catch (err) {
    miss(res, 502, `resize failed: ${(err as Error).message}`);
    return;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Content-Length', String(out.length));
  res.setHeader('Cache-Control', DERIVED_CACHE_CONTROL);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Derived-Tier', asset.tier);
  res.setHeader('X-Derive-Ms', String(Date.now() - started));
  res.end(headOnly ? undefined : out);
}
