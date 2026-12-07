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

/**
 * HOW MANY RESIZES RUN AT ONCE, per instance. A derivation is a few ms of
 * libvips, but a burst of distinct cards (a set page, or someone walking the
 * catalogue) would otherwise start one each, all at once, on a function that
 * also shares its threadpool with the fetches feeding it. Two keeps the work
 * bounded and still finishes a screen of micros in well under a frame budget's
 * worth of wall time each.
 */
export const MAX_CONCURRENT_RESIZES = 2;
let running = 0;
const waiting: Array<() => void> = [];
async function withResizeSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_RESIZES) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

type Derivation =
  | { ok: true; bytes: Buffer; ms: number }
  | { ok: false; status: 404 | 502; reason: string };

/**
 * ONE DERIVATION PER SOURCE AND TIER IN FLIGHT. Twenty requests for the same
 * micro arriving before the first finishes (an edge-cache miss fanned out, or a
 * client retrying) share a single fetch and a single resize instead of
 * starting twenty. The entry is dropped the moment it settles: this is
 * coalescing, not a cache — the CDN is the cache.
 */
const inFlight = new Map<string, Promise<Derivation>>();

function derive(asset: ParsedDerivedCard): Promise<Derivation> {
  const key = `${asset.sourceRelativePath}#${asset.tier}`;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const run = (async (): Promise<Derivation> => {
    const started = Date.now();
    const doFetch = fetchImpl ?? fetch;
    let source: Response;
    try {
      source = await doFetch(publicObjectUrl(asset.sourceRelativePath), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (err) {
      return { ok: false, status: 502, reason: `source fetch failed: ${(err as Error).message}` };
    }
    if (!source.ok) return { ok: false, status: 404, reason: `low not stored (${source.status})` };
    try {
      const input = Buffer.from(await source.arrayBuffer());
      const bytes = await withResizeSlot(() => (resizeImpl ?? sharpResize)(input, asset.width, asset.webpQuality));
      return { ok: true, bytes, ms: Date.now() - started };
    } catch (err) {
      return { ok: false, status: 502, reason: `resize failed: ${(err as Error).message}` };
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

/**
 * HEAD answers whether the tier CAN be made, without making it: one HEAD of
 * the stored `low`, no download and no resize. There is no Content-Length,
 * because the size is only known by doing the work HEAD exists to avoid.
 */
async function headDerived(res: ServerResponse, asset: ParsedDerivedCard): Promise<void> {
  const doFetch = fetchImpl ?? fetch;
  let source: Response;
  try {
    source = await doFetch(publicObjectUrl(asset.sourceRelativePath), { method: 'HEAD', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    miss(res, 502, `source fetch failed: ${(err as Error).message}`);
    return;
  }
  if (!source.ok) {
    miss(res, 404, `low not stored (${source.status})`);
    return;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Cache-Control', DERIVED_CACHE_CONTROL);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Derived-Tier', asset.tier);
  res.end();
}

export async function serveDerivedCard(res: ServerResponse, asset: ParsedDerivedCard, headOnly = false): Promise<void> {
  if (headOnly) return headDerived(res, asset);
  const d = await derive(asset);
  if (!d.ok) {
    miss(res, d.status, d.reason);
    return;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Content-Length', String(d.bytes.length));
  res.setHeader('Cache-Control', DERIVED_CACHE_CONTROL);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Derived-Tier', asset.tier);
  res.setHeader('X-Derive-Ms', String(d.ms));
  res.end(d.bytes);
}

/**
 * The one URL a derived tier is cached under. Vercel's rewrite turns
 * `/deckpal/images/<p>?x=1` into `/api/images?p=<p>&x=1`, so any parameter
 * besides `p` is something the client added — and every distinct query string
 * is a distinct CDN key, i.e. a fresh fetch and resize. Returns the canonical
 * path to redirect to when the request carries one, else null.
 * `refresh=tcgdex` is a `low`/`high` operation and means nothing here either.
 */
export function derivedRedirectTarget(rawUrl: string | undefined, subPath: string): string | null {
  const q = rawUrl?.indexOf('?') ?? -1;
  if (!rawUrl || q === -1) return null;
  const extra = rawUrl.slice(q + 1).split('&').some((pair) => pair !== '' && !pair.startsWith('p='));
  if (!extra) return null;
  // `subPath` is `p` as it arrived, and Vercel's rewrite percent-encodes it
  // (`en%2Fsv%2F…`). Answer the plain path, or the redirect would mint the
  // second cache key it exists to prevent. Only plain path characters pass.
  let plain = subPath;
  try {
    plain = decodeURIComponent(subPath);
  } catch {
    /* keep it raw */
  }
  return `/deckpal/images/${/^[A-Za-z0-9._/-]+$/.test(plain) ? plain : subPath}`;
}

/** Test seam: how many derivations are in flight and resizes running right now. */
export function __derivedState(): { inFlight: number; running: number } {
  return { inFlight: inFlight.size, running };
}
