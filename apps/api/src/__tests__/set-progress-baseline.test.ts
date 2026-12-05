/**
 * `GET /sets/:setId` progress for a set the caller has logged NOTHING in.
 *
 * user_set_progress rows are written by the first collection write to a set (recomputeSetProgress,
 * db.ts), so an untouched set has no row. The route read the missing row as `total: 0`, and the set
 * header rendered "0 / 0 Collected" over a 102-card set -- for a new account, over every set
 * (seen on production as the QA account, Base Set, 2026-12-05). The denominators are catalog facts,
 * not user facts: with no row they are counted from the catalog, by the SAME definitions the
 * recompute uses, and owned stays 0.
 *
 * Drives the REAL handler over a mocked RLS client (the search-energy-text.test.ts harness).
 * Run: node --import tsx --test src/__tests__/set-progress-baseline.test.ts (wired into `test:pure`).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import type { Request, Response } from 'express';
import { rlsStore, closePool } from '../db.js';
import { setsRouter } from '../routes/sets.js';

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

type Goal = { owned: number; total: number; pct: number; totalQuantity: number; setLevel?: number };
type Body = { progress?: { complete: Goal; master: Goal; grandmaster: Goal } };

const SET_ROW = {
  id: 7, tcgdex_id: 'base1', slug: 'base-set', name: 'Base Set', released_on: null,
  card_count_official: 102, card_count_total: 102, is_promo: false,
  logo_url: null, symbol_url: null, background_url: null,
  series_slug: 'base', series_name: 'Base', series_tcgdex_id: 'base',
};

async function getSet(userId: string | null, progressRows: unknown[]): Promise<{ sqls: string[]; body: Body }> {
  const sqls: string[] = [];
  const client = {
    async query(text: string) {
      sqls.push(text);
      if (/FROM card_set cs\s+JOIN series ser[\s\S]*WHERE cs\.tcgdex_id = \$1/.test(text)) return { rows: [SET_ROW] };
      if (/FROM user_set_progress WHERE user_id = \$1 AND set_id = \$2/.test(text)) return { rows: progressRows };
      if (/AS complete_total/.test(text)) return { rows: [{ complete_total: '102', master_total: '118', grand_total: '408' }] };
      return { rows: [] };
    },
  } as unknown as pg.PoolClient;
  const layer = setsRouter.stack.find((l) => l.route?.path === '/:setId');
  const handle = layer?.route?.stack[0]?.handle;
  assert.ok(handle, 'GET /sets/:setId is registered');
  const body = await rlsStore.run(client, () =>
    new Promise<Body>((resolve, reject) => {
      const res = {
        setHeader() { return this; },
        append() { return this; },
        set() { return this; },
        header() { return this; },
        vary() { return this; },
        status() { return this; },
        json(b: Body) { resolve(b); return this; },
      } as unknown as Response;
      const req = {
        query: {}, headers: {}, params: { setId: 'base1' },
        ...(userId ? { user: { id: userId } } : { identityResolution: 'anonymous' }),
      } as unknown as Request;
      handle(req, res, (e?: unknown) => reject(e ?? new Error('unexpected next()')));
    }),
  );
  return { sqls, body };
}

const baselineSql = (sqls: string[]) => sqls.find((s) => /AS complete_total/.test(s));

test('no progress row: the totals are the catalog counts, owned 0 -- never "0 / 0"', async () => {
  const { sqls, body } = await getSet('11111111-1111-1111-1111-111111111111', []);
  assert.ok(baselineSql(sqls), 'the catalog baseline was counted');
  assert.deepEqual(body.progress, {
    complete: { owned: 0, total: 102, pct: 0, totalQuantity: 0, setLevel: 0 },
    master: { owned: 0, total: 118, pct: 0, totalQuantity: 0 },
    grandmaster: { owned: 0, total: 408, pct: 0, totalQuantity: 0 },
  });
});

test('the baseline counts by the recompute\'s own definitions', async () => {
  const { sqls } = await getSet('11111111-1111-1111-1111-111111111111', []);
  const sql = baselineSql(sqls) ?? '';
  assert.match(sql, /JOIN variant_tier_resolved tr ON tr\.card_variant_id = cv\.id/);
  assert.match(sql, /count\(DISTINCT v\.card_id\)\s+AS complete_total/);
  assert.match(sql, /count\(\*\) FILTER \(WHERE v\.is_std OR \(NOT cs\.has_std AND v\.is_primary\)\)\s+AS master_total/);
  assert.match(sql, /count\(\*\)\s+AS grand_total/);
  assert.ok(!/collection_item/.test(sql), 'a catalog count reads no collection rows');
});

test('progress rows present: read as stored, and no baseline query is spent', async () => {
  const rows = [
    { goal: 'complete', owned_required: 51, total_required: 102, total_quantity: 60, set_level: 3 },
    { goal: 'master', owned_required: 51, total_required: 118, total_quantity: 55 },
    { goal: 'grandmaster', owned_required: 55, total_required: 408, total_quantity: 60 },
  ];
  const { sqls, body } = await getSet('11111111-1111-1111-1111-111111111111', rows);
  assert.equal(baselineSql(sqls), undefined);
  assert.equal(body.progress?.complete.total, 102);
  assert.equal(body.progress?.complete.owned, 51);
  assert.equal(body.progress?.complete.setLevel, 3);
});

test('anonymous: no progress block and no baseline query', async () => {
  const { sqls, body } = await getSet(null, []);
  assert.equal(body.progress, undefined);
  assert.equal(baselineSql(sqls), undefined);
});
