import { Router } from 'express';
import { cardImages, q, q1, toMajor } from '../db.js';
import { asyncHandler, catalogOrUserCache, clampInt, escapeLike, notFound, oneOf, str, strList } from '../http.js';
import { optionalUserId } from '../identity.js';
import { setChromeUrl } from '../images/setChrome.js';
import { pct } from '../insights/trainerLevel.js';
import { GOALS, type Goal } from '../missing.js';
import { raritySortSql } from '../rarity.js';

export const setsRouter: Router = Router();

const SORT_COLUMNS = {
  number: 'c.number_sort',
  name: 'c.name',
  price: 'price_minor',
  rarity: raritySortSql('c.rarity'),
  artist: 'c.illustrator',
} as const;
type SortKey = keyof typeof SORT_COLUMNS;
const OWN = ['all', 'have', 'need', 'dupes'] as const;
type Own = (typeof OWN)[number];

interface SetRow {
  id: string;
  tcgdex_id: string;
  slug: string;
  name: string;
  released_on: string | null;
  card_count_official: number | null;
  card_count_total: number | null;
  is_promo: boolean;
  logo_url: string | null;
  symbol_url: string | null;
  background_url: string | null;
  series_slug: string;
  series_name: string;
  series_tcgdex_id: string;
}

interface ProgressRow {
  goal: Goal;
  owned_required: number;
  total_required: number;
  total_quantity: number;
  set_level: number | null;
}

interface CardListRow {
  id: string;
  tcgdex_id: string;
  local_id: string;
  number_sort: string;
  name: string;
  category: string;
  rarity: string | null;
  illustrator: string | null;
  serie: string;
  setcode: string;
  variant_count: string;
  price_minor: number | null;
  price_currency: string | null;
  sum_qty: string | null;
  req_count: string;
  owned_req: string;
  dupe_req: string;
  standard_variants: StandardVariant[] | null;
  total_rows: string;
}

/** The subset of a card's variants the grid's count boxes need (standard tier only). */
interface StandardVariant {
  variantId: number;
  kind: string;
  displayName: string;
  tier: 'standard';
  quantity: number;
}

/** Builds the SQL boolean for the active ownership tab, given the goal. */
function ownPredicate(goal: Goal): { have: string; need: string; dupe: string } {
  if (goal === 'complete') {
    return {
      have: 'COALESCE(a.sum_qty,0) >= 1',
      need: 'COALESCE(a.sum_qty,0) = 0',
      dupe: 'COALESCE(a.sum_qty,0) >= 2',
    };
  }
  // master / grandmaster: (card,variant) pair fractions
  return {
    have: 'a.req_count > 0 AND a.owned_req = a.req_count',
    need: 'a.req_count > 0 AND a.owned_req < a.req_count',
    dupe: 'a.dupe_req >= 1',
  };
}

/**
 * GET /deckpal/api/sets/:setId — set detail.
 * :setId is the set's tcgdex_id (e.g. 'sv03.5', 'base1').
 * Query: own=all|have|need|dupes, sort=number|name|price|rarity|artist,
 *        dir=asc|desc, variant=<kind code> (repeatable), goal=complete|master|
 *        grandmaster, q=<text>, page, pageSize. Every filter/sort lives in the
 *        URL by design (ROUTE-MAP §3).
 */
setsRouter.get(
  '/:setId',
  asyncHandler(async (req, res) => {
    const setTcgdexId = req.params.setId;
    const set = await q1<SetRow>(
      `SELECT cs.id, cs.tcgdex_id, cs.slug, cs.name, cs.released_on,
              cs.card_count_official, cs.card_count_total, cs.is_promo,
              cs.logo_url, cs.symbol_url, cs.background_url,
              ser.slug AS series_slug, ser.name AS series_name, ser.tcgdex_id AS series_tcgdex_id
         FROM card_set cs
         JOIN series ser ON ser.id = cs.series_id
        WHERE cs.tcgdex_id = $1`,
      [setTcgdexId],
    );
    if (!set) throw notFound(`No set '${setTcgdexId}'`);
    // null when nobody is signed in (public catalog). Bound as SQL NULL below:
    // `ci.user_id = NULL` is UNKNOWN, so no collection row can join for any
    // user, and the ownership fields are omitted from the response.
    const userId = optionalUserId(req);

    const goal = oneOf<Goal>(req.query.goal, GOALS, 'complete');
    // ?own=have|need|dupes filters on ownership nobody has. Rather than serve a
    // silently empty (or silently complete) set page to a logged-out visitor,
    // the facet collapses to 'all' — and `query.own` in the response says so.
    const own = userId === null ? 'all' : oneOf<Own>(req.query.own, OWN, 'all');
    const sort = oneOf<SortKey>(req.query.sort, Object.keys(SORT_COLUMNS) as SortKey[], 'number');
    const dir = oneOf(req.query.dir, ['asc', 'desc'] as const, 'asc');
    const variantCodes = strList(req.query.variant);
    const search = str(req.query.q);
    const pageSize = clampInt(req.query.pageSize, 60, 1, 250);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const offset = (page - 1) * pageSize;

    // Progress: the three goals, straight from user_set_progress (authoritative;
    // Master/Grandmaster are pair fractions — do NOT recompute a card fraction).
    // Skipped entirely when anonymous — there is no row to read and no query to
    // spend a round trip on.
    const progressRows = userId === null ? [] : await q<ProgressRow>(
      `SELECT goal, owned_required, total_required, total_quantity, set_level
         FROM user_set_progress WHERE user_id = $1 AND set_id = $2`,
      [userId, set.id],
    );
    const byGoal = new Map(progressRows.map((p) => [p.goal, p]));
    // NO ROW IS NOT "0 OF 0". Rows are written by the first collection write to a
    // set (recomputeSetProgress, db.ts), so a set the caller has logged nothing in
    // has none -- for a new account, that is every set -- and reading the missing
    // row as total 0 put "0 / 0 Collected" over a 102-card set. The denominators
    // are catalog facts: count them here by the recompute's own definitions (card
    // fraction / master-required pairs / all pairs), with owned left at 0. Only
    // spent when there is a caller and no row.
    const baseline =
      userId !== null && progressRows.length === 0
        ? await q1<{ complete_total: string; master_total: string; grand_total: string }>(
            `WITH v AS (
               SELECT c.id AS card_id, cv.is_primary, (tr.tier = 'standard') AS is_std
                 FROM card c
                 JOIN card_variant cv ON cv.card_id = c.id
                 JOIN variant_tier_resolved tr ON tr.card_variant_id = cv.id
                WHERE c.set_id = $1
             ),
             card_std AS (SELECT card_id, bool_or(is_std) AS has_std FROM v GROUP BY card_id)
             SELECT count(DISTINCT v.card_id) AS complete_total,
                    count(*) FILTER (WHERE v.is_std OR (NOT cs.has_std AND v.is_primary)) AS master_total,
                    count(*) AS grand_total
               FROM v JOIN card_std cs ON cs.card_id = v.card_id`,
            [set.id],
          )
        : null;
    const baselineTotal: Record<Goal, number> = {
      complete: Number(baseline?.complete_total ?? 0),
      master: Number(baseline?.master_total ?? 0),
      grandmaster: Number(baseline?.grand_total ?? 0),
    };
    const goalOut = (g: Goal) => {
      const p = byGoal.get(g);
      const total = p?.total_required ?? baselineTotal[g];
      return {
        owned: p?.owned_required ?? 0,
        total,
        pct: pct(p?.owned_required ?? 0, total),
        totalQuantity: p?.total_quantity ?? 0,
        ...(g === 'complete' ? { setLevel: p?.set_level ?? 0 } : {}),
      };
    };

    // Header aggregates: set market value + most expensive card (primary variant,
    // TCGplayer/tcgcsv USD market). NULL prices simply don't contribute.
    const agg = await q1<{ sum_minor: string | null; max_minor: number | null; max_card: string | null; max_name: string | null; max_number: string | null }>(
      `SELECT sum(pc.market_minor)::bigint AS sum_minor,
              max(pc.market_minor) AS max_minor,
              (array_agg(c.tcgdex_id ORDER BY pc.market_minor DESC))[1] AS max_card,
              (array_agg(c.name      ORDER BY pc.market_minor DESC))[1] AS max_name,
              (array_agg(c.local_id  ORDER BY pc.market_minor DESC))[1] AS max_number
         FROM card c
         JOIN card_variant cv ON cv.card_id = c.id AND cv.is_primary
         JOIN price_current pc ON pc.card_variant_id = cv.id
          AND pc.source_code = 'tcgcsv' AND pc.currency_code = 'USD' AND pc.market_minor IS NOT NULL
        WHERE c.set_id = $1`,
      [set.id],
    );

    // Card list. All request values are bound params; sort/dir/goal come from
    // closed allow-lists mapped above, never interpolated from raw input.
    const pred = ownPredicate(goal);
    const ownFilterSql =
      own === 'have' ? `AND (${pred.have})` : own === 'need' ? `AND (${pred.need})` : own === 'dupes' ? `AND (${pred.dupe})` : '';
    const orderSql = `ORDER BY ${SORT_COLUMNS[sort]} ${dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, c.number_sort ASC`;

    // Params are appended in order and referenced by their live index — no value
    // from the request is ever concatenated into SQL.
    const params: unknown[] = [
      set.id, // $1
      userId, // $2
      variantCodes.length ? variantCodes : null, // $3
      goal, // $4 (drives the counted CASE)
    ];
    let searchSql = '';
    if (search) {
      params.push(`%${escapeLike(search)}%`);
      // Accent-insensitive name match: unaccent() folds diacritics on both sides
      // so "Poke" matches "Pokémon" (é ↔ e). local_id/number_sort are ASCII.
      searchSql = `AND (unaccent(c.name) ILIKE unaccent($${params.length}) OR c.local_id ILIKE $${params.length} OR c.number_sort ILIKE $${params.length})`;
    }
    params.push(pageSize);
    const limitIdx = params.length;
    params.push(offset);
    const offsetIdx = params.length;

    const rows = await q<CardListRow>(
      `WITH counted AS (
         SELECT c.id AS card_id, cv.id AS variant_id,
                COALESCE(ci.quantity,0) AS qty,
                CASE WHEN $4 = 'master' THEN (mrv.card_variant_id IS NOT NULL) ELSE true END AS counts
           FROM card c
           JOIN card_variant cv ON cv.card_id = c.id
      LEFT JOIN master_required_variant mrv ON mrv.card_variant_id = cv.id
      LEFT JOIN collection_item ci ON ci.card_variant_id = cv.id AND ci.user_id = $2
          WHERE c.set_id = $1
            AND ($3::text[] IS NULL OR cv.variant_kind_code = ANY($3))
       ),
       a AS (
         SELECT card_id,
                SUM(qty) FILTER (WHERE counts)               AS sum_qty,
                COUNT(*) FILTER (WHERE counts)               AS req_count,
                COUNT(*) FILTER (WHERE counts AND qty >= 1)  AS owned_req,
                COUNT(*) FILTER (WHERE counts AND qty >= 2)  AS dupe_req
           FROM counted GROUP BY card_id
       )
       SELECT c.id, c.tcgdex_id, c.local_id, c.number_sort, c.name, c.category,
              c.rarity, c.illustrator,
              ser.tcgdex_id AS serie, cs.tcgdex_id AS setcode,
              vc.variant_count,
              price.market_minor AS price_minor, price.currency_code AS price_currency,
              a.sum_qty, a.req_count, a.owned_req, a.dupe_req,
              sv.standard_variants,
              count(*) OVER() AS total_rows
         FROM a
         JOIN card c   ON c.id = a.card_id
         JOIN card_set cs ON cs.id = c.set_id
         JOIN series ser ON ser.id = cs.series_id
    LEFT JOIN LATERAL (SELECT count(*) AS variant_count FROM card_variant cv2 WHERE cv2.card_id = c.id) vc ON true
    -- Per-variant owned quantities for the grid's count boxes. Without these the
    -- web tiles each opened their own GET /cards/:id — one request per rendered
    -- tile (measured 18 at 1440px), each ~900 ms. Deliberately NOT filtered by the
    -- ?variant= facet ($3): the counters must show the card's real standard
    -- variants regardless of which variants the grid is filtered to, which is what
    -- the per-card endpoint returned.
    LEFT JOIN LATERAL (
                SELECT COALESCE(json_agg(json_build_object(
                         'variantId',   cv3.id,
                         'kind',        cv3.variant_kind_code,
                         'displayName', COALESCE(cv3.display_name, vk3.display_name),
                         'tier',        t3.tier,
                         'quantity',    COALESCE(ci3.quantity, 0)
                       ) ORDER BY cv3.sort_order), '[]'::json) AS standard_variants
                  FROM card_variant cv3
                  JOIN variant_kind vk3 ON vk3.code = cv3.variant_kind_code
                  JOIN variant_tier_resolved t3 ON t3.card_variant_id = cv3.id
             LEFT JOIN collection_item ci3 ON ci3.card_variant_id = cv3.id AND ci3.user_id = $2
                 WHERE cv3.card_id = c.id AND t3.tier = 'standard'
              ) sv ON true
    LEFT JOIN LATERAL (
                SELECT pc.market_minor, pc.currency_code
                  FROM card_variant cvp
                  JOIN price_current pc ON pc.card_variant_id = cvp.id
                   AND pc.source_code = 'tcgcsv' AND pc.currency_code = 'USD'
                 WHERE cvp.card_id = c.id AND cvp.is_primary
                 LIMIT 1
              ) price ON true
        WHERE true ${ownFilterSql} ${searchSql}
        ${orderSql}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params,
    );

    const total = set.card_count_total ?? 0;
    const official = set.card_count_official ?? total;
    const totalRows = rows.length ? Number(rows[0]!.total_rows) : 0;

    // Public catalog shape when nobody is signed in — safe for a shared cache
    // (PERF-02). See catalogOrUserCache in http.ts for the Vary: Authorization
    // reasoning that keeps a signed-in caller from ever seeing this cached copy.
    catalogOrUserCache(res, userId);
    res.json({
      set: {
        setId: set.tcgdex_id,
        slug: set.slug,
        name: set.name,
        series: { slug: set.series_slug, name: set.series_name, tcgdexId: set.series_tcgdex_id },
        releasedOn: set.released_on,
        isPromo: set.is_promo,
        printedCount: official,
        secretCount: Math.max(0, total - official),
        cardCountTotal: total,
        // Catalog column, else the approved crosswalk — see setChrome.ts.
        images: {
          logoUrl: setChromeUrl(set.tcgdex_id, 'logo', set.logo_url),
          symbolUrl: setChromeUrl(set.tcgdex_id, 'symbol', set.symbol_url),
          backgroundUrl: set.background_url,
        },
        marketValueUsd: toMajor(agg?.sum_minor ? Number(agg.sum_minor) : null, 'USD'),
        mostExpensiveCard: agg?.max_card
          ? { cardId: agg.max_card, name: agg.max_name, number: agg.max_number, marketUsd: toMajor(agg.max_minor, 'USD') }
          : null,
      },
      // The three-goal progress block is the caller's — omitted whole when there
      // is no caller, rather than sent as three zeroed goals.
      ...(userId === null
        ? {}
        : { progress: { complete: goalOut('complete'), master: goalOut('master'), grandmaster: goalOut('grandmaster') } }),
      query: { goal, own, sort, dir, variant: variantCodes, q: search ?? null, page, pageSize },
      pagination: { page, pageSize, total: totalRows, pageCount: Math.ceil(totalRows / pageSize) },
      cards: rows.map((r) => {
        const sumQty = Number(r.sum_qty ?? 0);
        const reqCount = Number(r.req_count);
        const ownedReq = Number(r.owned_req);
        const dupeReq = Number(r.dupe_req);
        const have = goal === 'complete' ? sumQty >= 1 : reqCount > 0 && ownedReq === reqCount;
        return {
          cardId: r.tcgdex_id,
          number: r.local_id,
          numberSort: r.number_sort,
          name: r.name,
          category: r.category,
          rarity: r.rarity,
          artist: r.illustrator,
          variantCount: Number(r.variant_count),
          // Standard-tier variants, so the grid's count boxes render from this
          // response instead of one GET /cards/:id per tile. `quantity` is the
          // caller's owned count and is stripped when there is no caller — the
          // variant list itself is catalog and stays.
          standardVariants: (r.standard_variants ?? []).map((v) =>
            userId === null ? { variantId: v.variantId, kind: v.kind, displayName: v.displayName, tier: v.tier } : v,
          ),
          images: cardImages(r.serie, r.setcode, r.local_id),
          price: r.price_minor !== null ? { market: toMajor(r.price_minor, r.price_currency ?? 'USD'), currency: (r.price_currency ?? 'USD').trim() } : null,
          // Ownership — omitted whole when anonymous. Everything in it (owned
          // count, have/need/dupe) is a fact about a person.
          ...(userId === null
            ? {}
            : {
                ownership: {
                  totalQuantity: sumQty,
                  requiredCount: reqCount,
                  ownedRequired: ownedReq,
                  have,
                  need: !have && (goal === 'complete' ? sumQty === 0 : reqCount > 0),
                  dupe: goal === 'complete' ? sumQty >= 2 : dupeReq >= 1,
                },
              }),
        };
      }),
    });
  }),
);
