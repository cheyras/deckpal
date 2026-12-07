/**
 * REST `GET /search` paging and free-text matching. Drives the REAL route handler inside a mocked
 * RLS client and captures the SQL it sends (the search-energy-text.test.ts harness): no database.
 *
 * What is pinned, and the live behaviour each one came from (2026-12-05):
 *  - the ORDER BY ends in a UNIQUE key. It used to end at `c.number_sort`, which thousands of cards
 *    share across sets, so LIMIT/OFFSET pages were cut from an order Postgres was free to change
 *    between requests: paging `q=1&sort=number` returned 720 rows of which 474 were distinct -- the
 *    same cards twice, and as many never shown;
 *  - `%`, `_` and `\` in the term are matched literally. Unescaped, `q=%` and `q=_` each "matched"
 *    all 21,455 cards;
 *  - a page past the end still reports the real total. `count(*) OVER()` rides on the rows, so a
 *    page with no rows reported total 0 and the app said "No cards match" for a query with 231.
 *
 * Run: node --import tsx --test src/__tests__/search-paging.test.ts (wired into `test:pure`).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import type { Request, Response } from 'express';
import { rlsStore, closePool } from '../db.js';
import { escapeLike } from '../http.js';
import { searchRouter } from '../routes/search.js';

Object.assign(process.env, {
  SUPABASE_MODE: '1',
  PGHOST: '127.0.0.1',
  PGPORT: '9',
  PGDATABASE: 'repair_no_network',
  PGUSER: 'repair',
  PGPASSWORD: '',
  PGSSLMODE: 'disable',
});

after(() => closePool());

type Call = { sql: string; params: unknown[] };
type Body = { pagination: { page: number; total: number; pageCount: number } };

async function runSearch(
  query: Record<string, string>,
  rowsFor: (sql: string) => unknown[] = () => [],
): Promise<{ calls: Call[]; body: Body }> {
  const calls: Call[] = [];
  const client = {
    async query(text: string, params: unknown[] = []) {
      calls.push({ sql: text, params: [...params] });
      return { rows: rowsFor(text) };
    },
  } as unknown as pg.PoolClient;
  const layer = searchRouter.stack.find((l) => l.route?.path === '/');
  const handle = layer?.route?.stack[0]?.handle;
  assert.ok(handle, 'GET /search is registered');
  const body = await rlsStore.run(client, () =>
    new Promise<Body>((resolve, reject) => {
      const res = {
        setHeader() { return this; },
        append() { return this; },
        set() { return this; },
        header() { return this; },
        status() { return this; },
        json(b: Body) { resolve(b); return this; },
      } as unknown as Response;
      const req = { query, headers: {}, params: {} } as unknown as Request;
      handle(req, res, (e?: unknown) => reject(e ?? new Error('unexpected next()')));
    }),
  );
  return { calls, body };
}

test('escapeLike: LIKE wildcards and the escape character are made literal', () => {
  assert.equal(escapeLike('pikachu'), 'pikachu');
  assert.equal(escapeLike('50%'), '50\\%');
  assert.equal(escapeLike('a_b'), 'a\\_b');
  assert.equal(escapeLike('a\\b'), 'a\\\\b');
  assert.equal(escapeLike('%_\\'), '\\%\\_\\\\');
});

for (const sort of ['name', 'number', 'price', 'rarity', 'released']) {
  test(`/search sort=${sort}: the order ends in a unique key, so pages cannot overlap`, async () => {
    for (const dir of ['asc', 'desc']) {
      const { calls } = await runSearch({ q: 'pikachu', sort, dir });
      const order = /ORDER BY[\s\S]*?(?=\s+LIMIT )/.exec(calls[0]!.sql)?.[0] ?? '';
      assert.match(order, /, c\.number_sort ASC, c\.id ASC$/, order);
    }
  });
}

test('/search q: wildcards in the term are bound escaped', async () => {
  for (const [term, bound] of [['%', '%\\%%'], ['_', '%\\_%'], ['a\\b', '%a\\\\b%'], ['Mr. Mime', '%Mr. Mime%']] as const) {
    const { calls } = await runSearch({ q: term });
    assert.ok(calls[0]!.params.includes(bound), `${term}: ${JSON.stringify(calls[0]!.params)}`);
  }
});

test('/search attack / ability: wildcards in the term are bound escaped', async () => {
  for (const param of ['attack', 'ability']) {
    const { calls } = await runSearch({ [param]: '100%' });
    assert.ok(calls[0]!.params.includes('%100\\%%'), JSON.stringify(calls[0]!.params));
  }
});

test('/search: a page past the end reports the real total, from a count over the same filter', async () => {
  const { calls, body } = await runSearch({ q: 'pikachu', rarity: 'Common', page: '999', pageSize: '60' }, (sql) =>
    /^\s*SELECT count\(\*\) AS n/.test(sql) ? [{ n: '231' }] : [],
  );
  assert.equal(calls.length, 2, 'the page query, then the count');
  const [page, count] = calls as [Call, Call];
  assert.deepEqual(count.params, page.params.slice(0, -2), 'same filter params, without LIMIT/OFFSET');
  assert.ok(!/LIMIT|OFFSET|ORDER BY/.test(count.sql), count.sql);
  // The count's WHERE is the page query's WHERE, verbatim.
  const where = (sql: string) => /\n\s*WHERE ([^\n]+)\n?/.exec(sql)?.[1]?.trim();
  assert.ok(where(count.sql));
  assert.ok(page.sql.includes(`WHERE ${where(count.sql)}`), 'count filters exactly as the page does');
  assert.deepEqual(body.pagination, { page: 999, pageSize: 60, total: 231, pageCount: 4 });
});

test('/search: page 1 with no rows is a real zero and costs no second query', async () => {
  const { calls, body } = await runSearch({ q: 'zzzzzz' });
  assert.equal(calls.length, 1);
  assert.equal(body.pagination.total, 0);
  assert.equal(body.pagination.pageCount, 0);
});
