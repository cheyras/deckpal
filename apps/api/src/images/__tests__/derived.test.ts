import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { DERIVED_TIERS, derivedCardAddress, parseDerivedCardPath, parseImagePath } from '@deckpal/storage';
import { DERIVED_CACHE_CONTROL, MAX_CONCURRENT_RESIZES, __derivedState, __setDerivedDeps, derivedRedirectTarget, serveDerivedCard } from '../derived.js';
import { handleImageRequest } from '../handler.js';
import type { IncomingMessage } from 'node:http';

/**
 * The derived card tiers (micro/mini): made on request from the stored `low`,
 * never stored. Pure — the resizer and the bucket read are stubbed, so this
 * needs no libvips, no network and no Supabase.
 */

test('micro and mini parse to the low they are made from', () => {
  const m = parseDerivedCardPath('en/sv/sv03.5/102/micro.webp');
  assert.ok(m);
  assert.equal(m.tier, 'micro');
  assert.equal(m.width, DERIVED_TIERS.micro.width);
  assert.equal(m.sourceRelativePath, 'images/en/sv/sv03.5/102.low.webp');
  const q = parseDerivedCardPath('en/ex/exu/question/mini.webp');
  assert.ok(q);
  assert.equal(q.ref.localId, '%3F', 'the spelled-out segment maps back to the catalog local id');
  assert.equal(q.sourceRelativePath, 'images/en/ex/exu/question.low.webp');
});

test('the derived parser is an allow-list, like parseImagePath', () => {
  for (const p of [
    'en/sv/sv03.5/102/low.webp', 'en/sv/sv03.5/102/micro.png', 'fr/sv/sv03.5/102/micro.webp',
    'en/sv/../102/micro.webp', 'en/sv/%2e%2e/102/micro.webp', 'en/sv/sv03.5/102/micro.webp?x=1',
    'en/sv/sv03.5/micro.webp', 'sets/sv03.5/micro.webp', '', 'en//sv03.5/102/micro.webp',
  ]) assert.equal(parseDerivedCardPath(p), null, p);
});

test('a derived tier is never a stored quality', () => {
  // parseImagePath feeds the fill/manifest path; it must keep refusing these.
  assert.deepEqual(parseImagePath('en/sv/sv03.5/102/micro.webp'), { ok: false, reason: 'bad-request' });
  assert.deepEqual(parseImagePath('en/sv/sv03.5/102/mini.webp'), { ok: false, reason: 'bad-request' });
});

test('derivedCardAddress rewrites only a low address', () => {
  assert.equal(derivedCardAddress('/deckpal/images/en/sv/sv03.5/102/low.webp', 'micro'), '/deckpal/images/en/sv/sv03.5/102/micro.webp');
  assert.equal(derivedCardAddress('/deckpal/images/en/sv/sv03.5/102/high.webp', 'micro'), null);
  assert.equal(derivedCardAddress('/deckpal/images/sets/sv03.5/logo.webp', 'mini'), null);
});

// ── serveDerivedCard ─────────────────────────────────────────────────────────

class FakeRes {
  statusCode = 0;
  headers: Record<string, string> = {};
  body: Buffer | undefined;
  headersSent = false;
  setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }
  end(b?: Buffer | string) { this.body = typeof b === 'string' ? Buffer.from(b) : b; this.headersSent = true; }
}

const env = { ...process.env };
beforeEach(() => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-unused';
});
afterEach(() => {
  __setDerivedDeps({});
  process.env = { ...env };
});

test('a stored low becomes resized bytes with a CDN-cacheable answer, and nothing is written', async () => {
  const asked: Array<{ url: string; method: string }> = [];
  __setDerivedDeps({
    fetch: (async (url: string, init?: RequestInit) => {
      asked.push({ url: String(url), method: init?.method ?? 'GET' });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as typeof fetch,
    resize: async (input, width, q) => Buffer.from(`resized:${input.length}:${width}:${q}`),
  });
  const res = new FakeRes();
  await serveDerivedCard(res as unknown as ServerResponse, parseDerivedCardPath('en/sv/sv03.5/102/micro.webp')!);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/webp');
  assert.equal(res.headers['cache-control'], DERIVED_CACHE_CONTROL);
  assert.match(DERIVED_CACHE_CONTROL, /s-maxage=\d+/, 'the CDN must be allowed to keep it');
  assert.equal(res.body?.toString(), `resized:3:${DERIVED_TIERS.micro.width}:${DERIVED_TIERS.micro.webpQuality}`);
  assert.deepEqual(asked, [{ url: 'https://example.supabase.co/storage/v1/object/public/card-art/images/en/sv/sv03.5/102.low.webp', method: 'GET' }],
    'exactly one read of the public low object — no upload, no manifest call');
});

test('a low not stored yet is a short-lived 404, never the grey placeholder', async () => {
  __setDerivedDeps({
    fetch: (async () => new Response('nope', { status: 400 })) as unknown as typeof fetch,
    resize: async () => { throw new Error('must not resize'); },
  });
  const res = new FakeRes();
  await serveDerivedCard(res as unknown as ServerResponse, parseDerivedCardPath('en/sv/sv03.5/102/mini.webp')!);
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers['cache-control'], 'public, max-age=60');
  assert.notEqual(res.headers['content-type'], 'image/webp');
});

test('a resize failure is a 502 with a short TTL', async () => {
  __setDerivedDeps({
    fetch: (async () => new Response(new Uint8Array([9]), { status: 200 })) as unknown as typeof fetch,
    resize: async () => { throw new Error('corrupt'); },
  });
  const res = new FakeRes();
  await serveDerivedCard(res as unknown as ServerResponse, parseDerivedCardPath('en/sv/sv03.5/102/micro.webp')!);
  assert.equal(res.statusCode, 502);
  assert.equal(res.headers['cache-control'], 'public, max-age=60');
});

test('sharp really makes a micro that small (the size claim the tier rests on)', async () => {
  const { default: sharp } = await import('sharp');
  // A 245x337 noisy image, roughly what a stored low is.
  const raw = Buffer.alloc(245 * 337 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
  const low = await sharp(raw, { raw: { width: 245, height: 337, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  __setDerivedDeps({ fetch: (async () => new Response(low, { status: 200 })) as unknown as typeof fetch });
  const res = new FakeRes();
  await serveDerivedCard(res as unknown as ServerResponse, parseDerivedCardPath('en/sv/sv03.5/102/micro.webp')!);
  assert.equal(res.statusCode, 200);
  const meta = await sharp(res.body!).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, DERIVED_TIERS.micro.width);
  assert.ok(res.body!.length < 1500, `micro is ${res.body!.length} bytes`);
});

// ── abuse bounds (Astra review of #445) ──────────────────────────────────────

const micro = (id: string) => parseDerivedCardPath(`en/sv/sv03.5/${id}/micro.webp`)!;
const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => { resolve = r; }); return { p, resolve }; };

test('concurrent requests for one card and tier share a single fetch and resize', async () => {
  let fetches = 0, resizes = 0;
  const gate = deferred();
  __setDerivedDeps({
    fetch: (async () => { fetches++; return new Response(new Uint8Array([1]), { status: 200 }); }) as unknown as typeof fetch,
    resize: async () => { resizes++; await gate.p; return Buffer.from('m'); },
  });
  const all = Array.from({ length: 20 }, () => new FakeRes());
  const done = Promise.all(all.map((r) => serveDerivedCard(r as unknown as ServerResponse, micro('102'))));
  await new Promise((r) => setTimeout(r, 10));
  gate.resolve();
  await done;
  assert.equal(fetches, 1, 'one source read');
  assert.equal(resizes, 1, 'one resize');
  assert.ok(all.every((r) => r.statusCode === 200 && r.body?.toString() === 'm'));
  assert.equal(__derivedState().inFlight, 0, 'coalescing is not a cache: the entry is dropped when it settles');
});

test('resizes of different cards are bounded, and all of them still finish', async () => {
  let peak = 0, now = 0;
  __setDerivedDeps({
    fetch: (async () => new Response(new Uint8Array([1]), { status: 200 })) as unknown as typeof fetch,
    resize: async () => { now++; peak = Math.max(peak, now); await new Promise((r) => setTimeout(r, 5)); now--; return Buffer.from('m'); },
  });
  const all = Array.from({ length: 12 }, () => new FakeRes());
  await Promise.all(all.map((r, i) => serveDerivedCard(r as unknown as ServerResponse, micro(String(100 + i)))));
  assert.ok(peak <= MAX_CONCURRENT_RESIZES, `peak ${peak} resizes at once`);
  assert.ok(all.every((r) => r.statusCode === 200));
  assert.deepEqual(__derivedState(), { inFlight: 0, running: 0 });
});

test('HEAD checks the source with a HEAD and never downloads or resizes', async () => {
  const methods: string[] = [];
  __setDerivedDeps({
    fetch: (async (_u: string, init?: RequestInit) => { methods.push(init?.method ?? 'GET'); return new Response(null, { status: 200 }); }) as unknown as typeof fetch,
    resize: async () => { throw new Error('HEAD must not resize'); },
  });
  const res = new FakeRes();
  await serveDerivedCard(res as unknown as ServerResponse, micro('102'), true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, undefined);
  assert.deepEqual(methods, ['HEAD']);
});

test('a query string other than the rewrite parameter p is sent to the canonical url', () => {
  const sub = 'en/sv/sv03.5/102/micro.webp';
  assert.equal(derivedRedirectTarget(`/api/images?p=${sub}`, sub), null);
  assert.equal(derivedRedirectTarget(`/deckpal/images/${sub}`, sub), null);
  assert.equal(derivedRedirectTarget(`/api/images?p=${sub}&nonce=1`, sub), `/deckpal/images/${sub}`);
  assert.equal(derivedRedirectTarget(`/api/images?nonce=2&p=${sub}`, sub), `/deckpal/images/${sub}`);
  assert.equal(derivedRedirectTarget(`/deckpal/images/${sub}?refresh=tcgdex`, sub), `/deckpal/images/${sub}`);
  // Vercel hands the function `p` percent-encoded; the Location is the plain path.
  const enc = encodeURIComponent(sub);
  assert.equal(derivedRedirectTarget(`/api/images?p=${enc}&nonce=3`, enc), `/deckpal/images/${sub}`);
});

test('the image handler redirects a cache-busted derived url without fetching or resizing', async () => {
  __setDerivedDeps({
    fetch: (async () => { throw new Error('must not fetch'); }) as unknown as typeof fetch,
    resize: async () => { throw new Error('must not resize'); },
  });
  const res = new FakeRes();
  const req = { method: 'GET', url: '/api/images?p=en/sv/sv03.5/102/micro.webp&nonce=7', headers: {} } as unknown as IncomingMessage;
  await handleImageRequest(req, res as unknown as ServerResponse);
  assert.equal(res.statusCode, 308);
  assert.equal(res.headers['location'], '/deckpal/images/en/sv/sv03.5/102/micro.webp');
  assert.match(res.headers['cache-control'] ?? '', /s-maxage=/, 'the redirect itself is edge-cached');
});
