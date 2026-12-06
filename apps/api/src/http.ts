import type { NextFunction, Request, Response, RequestHandler } from 'express';

/**
 * HTTP plumbing shared by all routes: async error funnel, a typed
 * ApiError, query-param coercion, and cache-header helpers.
 *
 * Caching posture: the catalog is near-static between syncs, so pure-catalog
 * responses (series, sets, cards, search vocab) get a short shared-cache TTL.
 * Anything that mixes in the user's collection (progress, own= filters, dex
 * capture, prices as-of) is marked private + must-revalidate so a stale
 * collection never renders.
 */

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const notFound = (msg = 'Not found'): ApiError => new ApiError(404, 'not_found', msg);
export const badRequest = (msg: string): ApiError => new ApiError(400, 'bad_request', msg);

/**
 * The canonical uuid shape, shared by every route that validates a uuid id
 * before it reaches Postgres (where a malformed uuid is a 22P02 error rather
 * than "no such row"). Each call site keeps its own 404/400 message.
 */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Wrap an async handler so thrown/rejected errors reach the error middleware. */
export function asyncHandler(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

/** body-parser `type` tags that mean "the request body could not be read", and what the caller is told. */
const BODY_PARSER_REFUSALS: Record<string, { status: number; code: string; message: string } | undefined> = {
  'entity.parse.failed': { status: 400, code: 'bad_request', message: 'Request body is not valid JSON.' },
  'request.aborted': { status: 400, code: 'bad_request', message: 'Request body was cut off before it finished.' },
  'request.size.invalid': { status: 400, code: 'bad_request', message: 'Request body does not match its Content-Length.' },
  'charset.unsupported': { status: 415, code: 'unsupported_media_type', message: 'Unsupported request charset. Send UTF-8.' },
  'encoding.unsupported': { status: 415, code: 'unsupported_media_type', message: 'Unsupported Content-Encoding.' },
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  // body-parser (express.json/express.urlencoded) signals an oversize body
  // with a plain Error tagged `type: 'entity.too.large'` and `status: 413`,
  // not an ApiError. Left alone that falls into the generic branch below and
  // the caller is told "Internal server error" — wrong (it is a 413, the
  // caller's mistake, not a server fault) and unactionable. scan/router.ts
  // already works around this by hand for its own raw-body parser (its
  // `readImageBody`); doing the translation here once, in the shared funnel,
  // covers every express.json()-guarded route (SEC-08) instead of asking each
  // one to repeat it — including /register's and /token's own parsers, whose
  // limit only became reachable once the blanket parser that used to shadow
  // them was removed.
  const sized = err as { type?: string; status?: number; statusCode?: number };
  if (sized?.type === 'entity.too.large' || sized?.status === 413 || sized?.statusCode === 413) {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large.' } });
    return;
  }
  // The parser's other refusals are the caller's mistake too, and used to fall
  // through to the 500 below: a truncated or hand-typed JSON body
  // (`entity.parse.failed`) told a script author "Internal server error" for
  // their own typo and logged it as an unhandled server fault. Keyed on
  // body-parser's own `type` tags, not on a bare 4xx `status`, so an unrelated
  // error that merely carries a status cannot pick its own response here. The
  // parser's message is never forwarded: it quotes the offending input.
  const unreadable = BODY_PARSER_REFUSALS[sized?.type ?? ''];
  if (unreadable) {
    res.status(unreadable.status).json({ error: { code: unreadable.code, message: unreadable.message } });
    return;
  }
  // Log the real error server-side; send a generic message to the client.
  console.error('[deckpal-api] unhandled', err);
  res.status(500).json({ error: { code: 'internal', message: 'Internal server error' } });
}

// ── Cache headers ────────────────────────────────────────────────────────────

/** Catalog data that changes only on a sync. Safe for a shared cache. */
export function catalogCache(res: Response, seconds = 300): void {
  res.setHeader('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=600`);
}

/**
 * Anything derived from the user's collection/prices. Private, never cached.
 *
 * `no-store` rather than `no-cache`: SECURITY.md promises "no-store" for
 * every private API response, and the two differ on a shared device — a
 * browser (or its disk cache) may keep a `no-cache` body around and merely
 * revalidate it before reuse, so a stale copy of one account's collection can
 * still be sitting on disk after that account signs out. `no-store` forbids
 * writing the response to any cache at all. The service worker already treats
 * every non-catalog GET as `NetworkOnly` with its own `fetchOptions: { cache:
 * 'no-store' }` (sw.ts), so this only tightens the HTTP contract to match
 * what the app already assumes.
 */
export function userCache(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store');
}

/**
 * Chooses the cache posture for a catalog route that EMBEDS the caller's
 * ownership at the same URL a signed-out visitor also hits (series/sets/cards:
 * `progress`, owned counts). `userId === null` means the request is genuinely
 * anonymous (identity.ts's `optionalUserId` — a settled "nobody", not "unknown")
 * — the response is then the plain catalog shape, byte-identical for every such
 * caller and safe for a shared cache. Anyone else gets the private, per-caller
 * response, exactly as before.
 *
 * `Vary: Authorization` on the catalog branch only: without it, a CDN that
 * cached the anonymous response for this URL could later hand that same body
 * to a request that DOES carry a credential, instead of ever reaching this
 * handler to compute that caller's ownership — the opposite failure from
 * leaking a private response, but still a correctness bug (a signed-in visitor
 * silently sees the signed-out shape). The web client only ever sends an
 * Authorization header when signed in (`apps/web/src/lib/api.ts`'s
 * `authHeaders()` returns `{}` when there is no session), so every anonymous
 * request already shares one cache key — "no header" — and this costs the
 * anonymous hit rate nothing. `search.ts`'s `catalogCache()` call is exempt: it
 * has no `userId` branch at all (no personalization is ever possible there), so
 * varying its cache by `Authorization` would only fragment it for no reason.
 *
 * `res.append`, not `res.setHeader`: index.ts's optional CORS middleware may
 * already have added `Vary: Origin` ahead of this (a fork with
 * `API_CORS_ORIGINS` set reflects the request's Origin into
 * `Access-Control-Allow-Origin`, so a shared cache needs to know Origin is a
 * second reason this response could differ). `setHeader` would silently
 * discard that and reintroduce exactly the bug this function exists to avoid,
 * for a different header. `append` composes: `Vary: Origin, Authorization`.
 */
export function catalogOrUserCache(res: Response, userId: string | null, seconds = 300): void {
  if (userId === null) {
    res.append('Vary', 'Authorization');
    catalogCache(res, seconds);
  } else {
    userCache(res);
  }
}

// ── Query-param coercion (all defensive; never throws on junk) ───────────────

export function str(v: unknown): string | undefined {
  if (typeof v === 'string' && v.length > 0) return v;
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  return undefined;
}

/**
 * A user-typed term made literal for LIKE / ILIKE: `%` and `_` are wildcards there and backslash is
 * the default escape character, so unescaped a search for "%" or "_" matched every row and one for
 * a lone backslash matched nothing. Wrap the result in your own `%…%`.
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** A repeatable param: ?variant=a&variant=b or a single ?variant=a. */
export function strList(v: unknown): string[] {
  if (typeof v === 'string') return v.length ? [v] : [];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
  return [];
}

function int(v: unknown, fallback: number): number {
  const s = str(v);
  if (s === undefined) return fallback;
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Bounded integer for pagination. */
export function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, int(v, fallback)));
}

/** Map a raw value against a closed allow-list (case-insensitive). */
export function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  const s = str(v)?.toLowerCase();
  const hit = allowed.find((a) => a.toLowerCase() === s);
  return hit ?? fallback;
}

// ── Body-text parsers (shared by the lists and decks routers) ───────────────

const NAME_MAX = 120;

/** Trimmed name, ≤ 120 chars. Required by default; `required = false` returns ''. */
export function parseName(v: unknown, required = true): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) {
    if (required) throw badRequest('name is required');
    return '';
  }
  if (s.length > NAME_MAX) throw badRequest(`name must be ≤ ${NAME_MAX} chars`);
  return s;
}

/** Optional free text: trimmed, ≤ max chars, empty → null (never stored as ''). */
export function parseOptText(v: unknown, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw badRequest(`${field} must be a string`);
  const s = v.trim();
  if (!s) return null;
  if (s.length > max) throw badRequest(`${field} must be ≤ ${max} chars`);
  return s;
}

// ── Raw-body helpers (Vercel compat) ────────────────────────────────────────

/**
 * Coerce an unknown value to a Buffer if it is buffer-like.
 *
 * Used by the avatar and scanner routes to normalise `req.body` after the raw-
 * body middleware runs.  Vercel's Node.js helpers may set `req.body` to a
 * `Buffer`, `Uint8Array`, or (for text content-types) a `string` before
 * Express's `express.raw()` can read the stream.  This function unifies them
 * into a plain `Buffer` the handlers can use.
 */
export function toBuffer(val: unknown): Buffer | null {
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val.buffer, val.byteOffset, val.byteLength);
  if (val instanceof ArrayBuffer) return Buffer.from(val);
  if (typeof val === 'string' && val.length > 0) return Buffer.from(val, 'latin1');
  return null;
}
