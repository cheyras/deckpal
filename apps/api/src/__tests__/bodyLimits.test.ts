/**
 * SEC-08: body-size limits are per-route, not one 12mb parser for the whole
 * app. The subtlety that makes this worth an in-process HTTP test rather than
 * just reading the source: `express.json()` no-ops on a request whose body a
 * PRIOR matching parser already consumed (body-parser's own `req._body`
 * check) — so whichever parser matches a given path FIRST decides its limit,
 * and a later, more generous parser for the same path can never override a
 * smaller one mounted ahead of it. That is exactly how the pre-fix bug
 * happened (the blanket 12mb parser on `app` shadowed /register's and
 * /token's own 16kb parsers), and it is exactly the property these tests
 * exercise directly rather than trusting the reasoning about it.
 *
 * `index.ts`'s own source order is checked separately by the meta-test in
 * rateLimit.test.ts ("body-size and bugs limiters mount most-specific-first").
 * These tests prove the MECHANISM that ordering depends on actually behaves
 * the way that meta-test assumes.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { errorMiddleware } from '../http.js';
import { mountOAuthServer } from '../oauthServer.js';
import { clientErrorsRouter } from '../routes/clientErrors.js';

/** A body of roughly `bytes` bytes of valid JSON: {"text":"aaaa...a"}. */
function jsonBodyOfSize(bytes: number): string {
  const overhead = '{"text":""}'.length;
  const fill = 'a'.repeat(Math.max(0, bytes - overhead));
  return JSON.stringify({ text: fill });
}

/**
 * A body with exactly `chars` CHARACTERS (JS string length / UTF-16 code
 * units) of a real multibyte character, encoded as raw UTF-8 — this repo's
 * own browser client's `JSON.stringify` never escapes non-ASCII. '戦' is one
 * BMP character outside Latin-1 — one UTF-16 code unit, three UTF-8 bytes —
 * the worst realistic RAW-UTF-8 ratio (astral/emoji characters cost two code
 * units for four bytes, a ratio of two, not three).
 */
function jsonBodyOfCharCount(field: string, chars: number): string {
  return JSON.stringify({ [field]: '戦'.repeat(chars) });
}

/**
 * The same, but ASCII-escaped the way a non-browser client commonly
 * serializes JSON — Python's `json.dumps` defaults to `ensure_ascii=True`,
 * and it is a common default in other ecosystems too. These routes are
 * reachable over the plain REST API (a personal access token, an MCP
 * client, any script), not only this repo's own browser client, so this is
 * a real client shape, not a hypothetical one. `\uXXXX` costs 6 ASCII bytes
 * per character that was 1 UTF-16 code unit — a ratio of 6, not 3, which is
 * exactly the gap an earlier version of this PR's x3 sizing missed.
 */
function jsonBodyOfCharCountEscaped(field: string, chars: number): string {
  const raw = JSON.stringify({ [field]: '戦'.repeat(chars) });
  return raw.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

async function withServer(app: express.Express, run: (origin: string) => Promise<void>): Promise<void> {
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  try {
    await run(origin);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
}

function postJson(origin: string, path: string, body: string): Promise<Response> {
  return fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
}

// The exact per-route sizing this PR ships in index.ts, replicated here so
// the mechanism can be exercised without importing the real createApp() (and
// its live-DB dependencies: the RLS pool, admin bootstrap, model checks…).
function buildBodyLimitFixture(): express.Express {
  const app = express();
  app.use('/bugs', express.json({ limit: '12mb' }));
  app.use('/client-errors', express.json({ limit: '32kb' }));
  app.use('/dev/scan-queue', express.json({ limit: '4200kb' }));
  app.use('/dev/scan-flags', express.json({ limit: '4200kb' }));
  app.use('/decke', express.json({ limit: '2mb' }));
  app.use('/lists', express.json({ limit: '2mb' }));
  app.use('/decks', express.json({ limit: '512kb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use('/client-errors', clientErrorsRouter);
  const echo: express.RequestHandler = (req, res) => {
    const body = req.body as { text?: string; strategyMd?: string; rawLog?: string; jpg?: string; png?: string };
    res.status(200).json({ received: (body.text ?? body.strategyMd ?? body.rawLog ?? body.jpg ?? body.png)?.length ?? 0 });
  };
  for (const path of ['/bugs', '/dev/scan-queue', '/dev/scan-flags', '/decke', '/lists', '/decks', '/generic']) {
    app.post(path, echo);
  }
  app.use(errorMiddleware);
  return app;
}

describe('per-route body-size limits (SEC-08)', () => {
  it('/client-errors logs a normal beacon and rejects a body over 32kb before its handler', async () => {
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const originalError = console.error;
      const lines: string[] = [];
      console.error = (...args: unknown[]) => { lines.push(args.join(' ')); };
      try {
        const beacon = { route: '/decks/abc', message: 'Render failed', stack: 'Error: boom\n at CardGrid', buildId: 'deadbeef' };
        const ok = await postJson(origin, '/client-errors', JSON.stringify(beacon));
        assert.equal(ok.status, 204);
        assert.equal(lines.length, 1);
        const logged = JSON.parse(lines[0]!.replace(/^\[client-error\] /, ''));
        assert.match(logged.ts, /^\d{4}-\d{2}-\d{2}T/);
        assert.deepEqual({ ...logged, ts: undefined }, { ...beacon, ts: undefined });

        const tooBig = await postJson(origin, '/client-errors', JSON.stringify({ ...beacon, stack: 'x'.repeat(33_000) }));
        assert.equal(tooBig.status, 413);
        assert.equal((await tooBig.json()).error.code, 'payload_too_large');
        assert.equal(lines.length, 1, 'the oversized beacon never reaches the logging handler');
      } finally {
        console.error = originalError;
      }
    });
  });

  it('the default (100kb) accepts a small body and rejects one just over it — as a proper 413, not a 500', async () => {
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const ok = await postJson(origin, '/generic', jsonBodyOfSize(50_000));
      assert.equal(ok.status, 200);

      const tooBig = await postJson(origin, '/generic', jsonBodyOfSize(150_000));
      assert.equal(tooBig.status, 413, 'oversize body on the default parser must 413, not 500');
      assert.equal((await tooBig.json()).error.code, 'payload_too_large');
    });
  });

  it('/bugs accepts up to ~12mb — a size that would 413 on the 100kb default', async () => {
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const big = await postJson(origin, '/bugs', jsonBodyOfSize(8_000_000)); // a real screenshot dataURL, well over 100kb
      assert.equal(big.status, 200, "/bugs's own 12mb parser must win over the 100kb default, not be shadowed by it");

      const tooBig = await postJson(origin, '/bugs', jsonBodyOfSize(13_000_000));
      assert.equal(tooBig.status, 413);
    });
  });

  it('/dev/scan-queue and /dev/scan-flags accept a REAL max-size (3 MiB decoded) base64 photo', async () => {
    // The regression review found: 3,145,728 decoded bytes (MAX_PHOTO_BYTES /
    // MAX_UPLOAD_BYTES) divides evenly by 3, so its base64 form is EXACTLY
    // 4,194,304 bytes (4mb) on the wire -- leaving no room at all for the
    // {"jpg":...,"name":...,"source":...} wrapper around it. A bare 4mb
    // parser 413'd a real max-size upload from a client that had done
    // everything right. This sends an ACTUAL base64-encoded 3 MiB buffer,
    // not an ASCII approximation, to prove the real (not estimated) wire size
    // fits.
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const maxSizePhoto = Buffer.alloc(3 * 1024 * 1024).toString('base64');
      assert.equal(Buffer.byteLength(maxSizePhoto), 4 * 1024 * 1024, 'sanity: base64 of an exact 3 MiB buffer is an exact 4 MiB string');

      const queueBody = JSON.stringify({ jpg: maxSizePhoto, name: 'photo-1.jpg', source: 'upload' });
      const queueRes = await fetch(origin + '/dev/scan-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: queueBody });
      assert.equal(queueRes.status, 200, 'a real max-size (3 MiB decoded) queue photo, with its wrapper, must not 413');

      const flagsBody = JSON.stringify({ png: maxSizePhoto, meta: { note: 'flagged' } });
      const flagsRes = await fetch(origin + '/dev/scan-flags', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: flagsBody });
      assert.equal(flagsRes.status, 200, 'a real max-size (3 MiB decoded) flagged frame, with its wrapper, must not 413');

      // Still caps well short of the earlier, far more generous defaults.
      for (const path of ['/dev/scan-queue', '/dev/scan-flags']) {
        const tooBig = await postJson(origin, path, jsonBodyOfSize(4_500_000));
        assert.equal(tooBig.status, 413, `${path} still caps well under the old 12mb default`);
      }
    });
  });

  it('/decke accepts up to ~2mb (MAX_TEXT x2 + MAX_TOOLS worth of tool records)', async () => {
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const ok = await postJson(origin, '/decke', jsonBodyOfSize(1_500_000));
      assert.equal(ok.status, 200, "a worst-case transcript turn must fit /decke's 2mb parser");
      const tooBig = await postJson(origin, '/decke', jsonBodyOfSize(2_300_000));
      assert.equal(tooBig.status, 413);
    });
  });

  it('/decke accepts a real worst-case MULTIBYTE transcript turn (2x MAX_TEXT in Japanese)', async () => {
    // The regression review found: an earlier version of this parser was
    // sized by character count, but a limit here is measured in UTF-8
    // bytes, and a BMP character outside Latin-1 is 1 code unit but 3 bytes.
    // 24,000 Japanese characters in ONE field is already 3x the naive
    // estimate; deckeHistory.ts allows TWO such fields (asked + answered).
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const body = JSON.stringify({ asked: '戦'.repeat(24_000), answered: '戦'.repeat(24_000) });
      const res = await fetch(origin + '/decke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      assert.equal(res.status, 200, 'a legitimate Japanese transcript turn at both MAX_TEXT fields must not 413');
    });
  });

  it('/decke accepts the same transcript turn ASCII-escaped, the way a non-browser client serializes it', async () => {
    // /decke is reachable over the plain REST API (a personal access token
    // or MCP client), not only this repo's own browser client. A second
    // review pass found that x3 (raw UTF-8) is not the true worst case: a
    // client whose JSON encoder escapes non-ASCII (Python's `json.dumps`
    // defaults to this) costs 6 ASCII bytes per character, not 3.
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const raw = JSON.stringify({ asked: '戦'.repeat(24_000), answered: '戦'.repeat(24_000) });
      const body = raw.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
      const res = await fetch(origin + '/decke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      assert.equal(res.status, 200, 'an ASCII-escaped transcript turn at both MAX_TEXT fields must not 413');
    });
  });

  it('/lists accepts up to ~2mb (BULK_MAX items x NOTE_MAX notes, sized for escaped JSON)', async () => {
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const ok = await postJson(origin, '/lists', jsonBodyOfSize(1_500_000));
      assert.equal(ok.status, 200, "a worst-case bulk add must fit /lists's 2mb parser");
      const tooBig = await postJson(origin, '/lists', jsonBodyOfSize(2_300_000));
      assert.equal(tooBig.status, 413);
    });
  });

  it('/decks accepts a legitimate non-English strategy guide and battle log, raw UTF-8 or ASCII-escaped', async () => {
    // decks.ts's STRATEGY_MAX (40,000 chars) and RAW_LOG_MAX (50,000 chars)
    // are character counts. Review caught this route missing an exception
    // entirely on the first pass, and then caught the x3 sizing itself as
    // insufficient on the second: Python's `json.dumps` (ensure_ascii=True,
    // the default) encodes a supported 50,000-character rawLog as 300,013
    // bytes, over any x3-sized limit. This checks both serializations a real
    // client might actually send, not an estimate of either.
    const app = buildBodyLimitFixture();
    await withServer(app, async (origin) => {
      const strategy = await fetch(origin + '/decks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: jsonBodyOfCharCount('strategyMd', 40_000),
      });
      assert.equal(strategy.status, 200, 'a full-length raw-UTF-8 strategy guide must not 413 on /decks');

      const log = await fetch(origin + '/decks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: jsonBodyOfCharCount('rawLog', 50_000),
      });
      assert.equal(log.status, 200, 'a full-length raw-UTF-8 battle log must not 413 on /decks');

      const escapedLog = await fetch(origin + '/decks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: jsonBodyOfCharCountEscaped('rawLog', 50_000),
      });
      assert.equal(escapedLog.status, 200, 'the same battle log, ASCII-escaped like a Python client would send it, must not 413 either');

      const tooBig = await postJson(origin, '/decks', jsonBodyOfSize(600_000));
      assert.equal(tooBig.status, 413, '/decks still caps at 512kb for anything genuinely oversized');
    });
  });

  it('regression control: reversing the mount order lets the blanket default shadow a named exception', async () => {
    // This is the actual failure mode SEC-08 fixes for /register and /token:
    // body-parser no-ops on an already-consumed body, so whichever parser for
    // a path runs FIRST wins. Mounting the small default BEFORE the named
    // exception (the wrong order) reproduces exactly that bug for /bugs here,
    // which is what makes the real ordering in index.ts load-bearing rather
    // than cosmetic.
    const app = express();
    app.use(express.json({ limit: '100kb' })); // wrong: default mounted first
    app.use('/bugs', express.json({ limit: '12mb' })); // now a no-op for any body the default already accepted or rejected
    app.post('/bugs', (req, res) => res.status(200).json({ received: (req.body as { text?: string }).text?.length ?? 0 }));
    app.use(errorMiddleware);
    await withServer(app, async (origin) => {
      const wouldBeFineOn12mb = await postJson(origin, '/bugs', jsonBodyOfSize(500_000));
      assert.equal(wouldBeFineOn12mb.status, 413, 'proves the bug: /bugs\'s 12mb parser is shadowed when mounted after the default');
    });
  });
});

describe('SEC-08: /register and /token — the dead-code fix, proven end to end', () => {
  it('/register rejects an oversize body with its own 413, never reaching the handler (no blanket parser upstream)', async () => {
    const app = express();
    mountOAuthServer(app); // exactly as index.ts now mounts it: nothing precedes it that reads the body
    app.use(errorMiddleware);
    await withServer(app, async (origin) => {
      const res = await postJson(origin, '/register', jsonBodyOfSize(20_000)); // over the 16kb limit in oauthServer.ts
      assert.equal(res.status, 413, "/register's own 16kb parser must now actually run and reject an oversize body");
    });
  });

  it('/token rejects an oversize body the same way', async () => {
    const app = express();
    mountOAuthServer(app);
    app.use(errorMiddleware);
    await withServer(app, async (origin) => {
      const res = await postJson(origin, '/token', jsonBodyOfSize(20_000));
      assert.equal(res.status, 413, "/token's own 16kb parser must now actually run and reject an oversize body");
    });
  });
});

describe('a body the parser cannot read is the caller\'s 4xx, never a 500', () => {
  function fixture(): express.Express {
    const app = express();
    app.use(express.json());
    app.post('/echo', (req, res) => res.status(200).json({ ok: true, body: req.body as unknown }));
    app.use(errorMiddleware);
    return app;
  }

  it('malformed JSON is a 400 bad_request in the API error shape, and is not logged as an unhandled fault', async () => {
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args); };
    try {
      await withServer(fixture(), async (origin) => {
        const res = await postJson(origin, '/echo', '{"text": "unterminated');
        assert.equal(res.status, 400, 'a truncated JSON body is the caller\'s mistake, not a server fault');
        const body = (await res.json()) as { error?: { code?: string; message?: string } };
        assert.equal(body.error?.code, 'bad_request');
        assert.match(body.error?.message ?? '', /JSON/);
        // The parser's own message quotes the offending input; none of it goes back out.
        assert.doesNotMatch(body.error?.message ?? '', /unterminated/);
      });
    } finally {
      console.error = original;
    }
    assert.equal(logged.length, 0, 'a client typo must not page anyone as "[deckpal-api] unhandled"');
  });

  it('an unsupported charset is a 415, not a 500', async () => {
    await withServer(fixture(), async (origin) => {
      const res = await fetch(origin + '/echo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=klingon' },
        body: '{}',
      });
      assert.equal(res.status, 415);
      const body = (await res.json()) as { error?: { code?: string } };
      assert.equal(body.error?.code, 'unsupported_media_type');
    });
  });

  it('a genuine server fault is still a generic 500', async () => {
    const app = express();
    app.get('/boom', () => { throw new Error('secret detail'); });
    app.use(errorMiddleware);
    const original = console.error;
    console.error = () => {};
    try {
      await withServer(app, async (origin) => {
        const res = await fetch(origin + '/boom');
        assert.equal(res.status, 500);
        assert.doesNotMatch(await res.text(), /secret detail/);
      });
    } finally {
      console.error = original;
    }
  });
});
