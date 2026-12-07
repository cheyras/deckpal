import type { ActorCapabilities, FeatureAccess, RoleRef, AiOverride, AiUsagePage, AiUsageDetail, CostObservations } from './adminTypes'
// API client — consumes deckpal-api (read-only contract, API.md).
// Cloud: /api (Vercel). Self-host: /deckpal/api (behind nginx proxy).
//
// THIS FILE OWNS THE BASE PATH. Nothing else in apps/web may write an API path
// literal: the two deployments disagree about the prefix, so a hand-rolled
// `fetch('/deckpal/api/…')` works in exactly one of them and, in the other,
// lands on the SPA fallback — HTTP 200 with HTML, which sails past `res.ok`
// and dies in the JSON parser with a message that names nothing (see
// ./jsonContentType.ts, and issues #89 / #113 where that shipped). A caller
// with no method here should get one, not a fetch of its own.
// `apps/web/scripts/check-api-base.mjs` enforces this at build time.

import { isCloudMode } from './supabase'
import { readSession, refreshSessionBounded } from './authSession'
import { isPublicPathname } from './landingRoute'
import { isJsonContentType } from './jsonContentType'
import { remainingPages } from './pagePlan'
import type { ValueRangeKey } from './insightsCaption'
import type { PriceGrain, PriceHistoryPoint } from './priceGrain'
import type { AppDefaults, AdminUser, PageResult, RoleList, AuditEvent, CreditSettings, CreditPolicy, CreditPack, CreditEvent, Wallet, CreditOrder, CreditSummary, AdminCreditOrder } from './adminTypes'
import type { Goal } from '../routes/setSearch'

/** Public, pseudonymised shapes returned by the Deck-E improvement readers. */
export type DeckeImprovementCoverage = 'complete' | 'partial' | 'unknown'
export interface DeckeImprovementTokens { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; reasoning: number | null }
export interface DeckeImprovementConversation { id: string; date: string; buildFirst: string | null; buildLast: string | null; costUsd: number | null; costCoverage: DeckeImprovementCoverage; hasError: boolean }
export interface DeckeImprovementListItem extends DeckeImprovementConversation { turnCount: number }
export interface DeckeImprovementList { items: DeckeImprovementListItem[]; nextCursor: string | null }
export interface DeckeImprovementLeg { id: string; leg: number; asked: string | null; answered: string | null; modelId: string | null; provider: string | null; tokens: DeckeImprovementTokens; costUsd: number | null; costCoverage: DeckeImprovementCoverage; costSource: string | null; status: string | null; finishReason: string | null; buildSha: string | null; buildPr: number | null; error: unknown; toolCalls: unknown }
export interface DeckeImprovementEvent { ordinal: number; batch: number; batchOrdinal: number; legId: string | null; kind: string; payload: unknown }
export interface DeckeImprovementTurn { seq: number; asked: string; answered: string; tools: unknown; feedback: number | null; feedbackComment: string | null; offsetSeconds: number; tokens: DeckeImprovementTokens; costUsd: number | null; costCoverage: DeckeImprovementCoverage; buildSha: string | null; buildPr: number | null; finishReason: string | null; hasError: boolean; legs: DeckeImprovementLeg[]; events: DeckeImprovementEvent[] }
export interface DeckeImprovementDetail { conversation: DeckeImprovementConversation; turns: DeckeImprovementTurn[] }
/** A knowledge note as a reviewer sees it (`GET /admin/knowledge`). Every text field is the proposer's, not DeckPal's. */
export type KnowledgeNoteStatus = 'pending' | 'approved' | 'rejected'
export interface KnowledgeNote { id: number; cards: string[]; statement: string; sourceUrl: string; quote: string; status: KnowledgeNoteStatus; proposedAt: string; flags: string[]; reviewedAt: string | null; reviewReason: string | null }
export interface KnowledgeQueue { notes: KnowledgeNote[]; next: number | null }

const BASE = isCloudMode ? '/api' : '/deckpal/api'

// EVERY request in the app went through an unbounded `getSession()` here, which
// is why issue #75 could empty the public catalog as well as blank the landing
// page: one stalled token refresh and no query anywhere ever fired. Bounded now
// — past the deadline the request goes out unauthenticated, and a 401 (a
// FINITE failure the UI can render) beats a spinner that never resolves. See
// lib/sessionDeadline.ts.
async function authHeaders(): Promise<Record<string, string>> {
  if (!isCloudMode) return {}
  const { session } = await readSession()
  if (!session) return {}
  return { Authorization: `Bearer ${session.access_token}` }
}

async function handle401(path: string, init: RequestInit): Promise<Response | null> {
  if (!isCloudMode) return null
  const { error, timedOut } = await refreshSessionBounded()
  // A refresh that never answered is NOT a rejected credential. Falling into
  // the branch below would hard-redirect to /auth — i.e. sign somebody out over
  // a bad connection. The caller gets an error it can show; the session is left
  // exactly where it was.
  if (timedOut) throw new Error('Session check timed out')
  if (error) {
    // Only hard-redirect when NOT already on a public page — otherwise
    // AppShell's ProfileChip (which fires an auth-required overview call)
    // creates an infinite location.assign → page-reload → 401 →
    // location.assign loop. Same predicate the router and shell use, so the
    // three can never disagree about which pages are safe to sit on.
    if (!isPublicPathname(window.location.pathname)) {
      // Literal '/auth': the !isCloudMode early return above means the
      // self-host arm of a mode ternary could never be taken here. `next`
      // carries the page that just 401'd (UXC-06 — the same "drop the
      // destination on the way to /auth" bug as AuthGuard's redirect, just
      // reached from a stale session instead of never having had one).
      const next = encodeURIComponent(`${window.location.pathname}${window.location.search}`)
      window.location.assign(`/auth?next=${next}`)
    }
    throw new Error('Session expired')
  }
  const h = await authHeaders()
  return fetch(`${BASE}${path}`, { ...init, headers: { ...init.headers as Record<string, string>, ...h } })
}

/**
 * An API failure that still knows its HTTP status.
 *
 * ── WHY THE STATUS HAD TO COME BACK ──────────────────────────────────────────
 *
 * Every failure here used to be a bare `Error` carrying only a message, so a
 * caller that needed to tell "gone" from "broken" had no choice but to match on
 * the server's PROSE. Deck-E's history did exactly that —
 * `/no such conversation/i` — to show "this was deleted" instead of "something
 * went wrong", and that is a coupling to a sentence somebody will reword.
 *
 * `status` is the fact. The message stays exactly as it was, so nothing that
 * reads it changes, and `instanceof Error` still holds for everything that
 * catches broadly.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

function extractError(res: Response): Promise<string> {
  return res.json().then(
    (b: { error?: { message?: string } }) => b?.error?.message ?? `HTTP ${res.status}`,
    () => `HTTP ${res.status}`,
  )
}

/** Build the error for a failed response, status included. */
async function apiError(res: Response): Promise<ApiError> {
  return new ApiError(await extractError(res), res.status)
}

/**
 * Parse a SUCCESSFUL response, refusing anything that is not JSON.
 *
 * A 2xx with an HTML body is the signature of "this deployment does not route
 * that path" — the SPA fallback answered instead of the API. `res.ok` cannot
 * see it and `res.json()` reports it as a parser syntax error with no context
 * (WebKit's is the notorious "The string did not match the expected pattern.").
 * Naming the path and the type that came back is the difference between a bug
 * report somebody can act on and one that reads as "the app is broken".
 *
 * The failure arm is an `ApiError` like every other failure here, so nothing
 * that already catches API failures needs to learn a new shape.
 */
async function jsonBody<T>(res: Response, path: string): Promise<T> {
  const contentType = res.headers.get('content-type')
  if (!isJsonContentType(contentType)) {
    throw new ApiError(
      `${BASE}${path} answered ${res.status} with ${contentType ?? 'no content type'} instead of JSON — ` +
        'this build is asking for an API path the deployment does not serve.',
      res.status,
    )
  }
  return res.json() as Promise<T>
}

// The one fetch pipeline: request → single 401-refresh retry (handle401, which
// re-sends the same init with fresh auth headers) → ApiError on failure →
// parsed JSON. Callers own their init — headers, body, keepalive, signal — and
// this owns what happens to it. keepaliveJson stays off this path on purpose:
// it has no 401 retry (see its comment).
async function request<T>(path: string, init: RequestInit): Promise<T> {
  let res = await fetch(`${BASE}${path}`, init)
  if (res.status === 401) {
    const retry = await handle401(path, init)
    if (retry) res = retry
  }
  if (res.status === 403 && path !== '/me') window.dispatchEvent(new Event('deckpal:forbidden'))
  if (!res.ok) throw await apiError(res)
  return jsonBody<T>(res, path)
}

/**
 * Report an uncaught render error to the maintainer (see
 * `components/ErrorBoundary.tsx`, `apps/api/src/routes/clientErrors.ts`).
 *
 * Deliberately NOT `request()`/`send()`: this runs from inside an error
 * boundary, which is exactly the wrong place for a second failure mode to
 * appear from. No auth (the endpoint takes none — a signed-out visitor's
 * crash on the public catalog is just as worth knowing about), no 401
 * retry, no thrown `ApiError`, no parsed response — the server answers 204
 * and there is nothing to do with success or failure alike. `keepalive`
 * so the report still lands if the same click that triggered it also
 * navigates away (e.g. the fallback's own "Go home").
 */
export function reportClientError(payload: { route: string; message: string; stack?: string; buildId?: string }): void {
  void fetch(`${BASE}/client-errors`, {
    method: 'POST',
    keepalive: true,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }).catch(() => {
    // Nothing to do — see the function comment. Swallowed, not logged: a
    // console.error for a telemetry beacon that failed to send its own
    // console.error would be noise on top of noise.
  })
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const headers = await authHeaders()
  return request<T>(path, { signal, headers })
}

async function send<T>(
  method: 'PATCH' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  // OPTIONAL, and the caller that needs it is a write. Deck-E's approval card
  // commits a corrected batch while the whole chat is frozen waiting on it —
  // busy, composer refusing input, both buttons disabled — so a stalled
  // connection there parks the panel with no way out but a reload. A deadline
  // is the difference between "this failed" and "this is still going".
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...await authHeaders() }
  return request<T>(path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  })
}

/**
 * Reachability probe for the offline banner's truthfulness check
 * (`lib/useConnectivity.ts`). Deliberately bypasses `request()`: no auth
 * header, no 401 retry, no JSON parsing — a 401 still proves the round trip
 * completed, which is the only thing this is asking. Resolves the instant
 * ANY response arrives and rejects only on a real network failure or the
 * caller's own `AbortSignal`.
 *
 * `/me` on purpose, not `/health`: `sw.ts`'s `publicCatalog` allowlist routes
 * `/health` NetworkFirst, so a stale cached 200 could answer "reachable"
 * while genuinely offline — exactly the false confidence this probe exists to
 * rule out. `/me` isn't on that list, so the service worker always sends it
 * to the network.
 *
 * `redirect: 'manual'`, so this never actually follows one: self-host's
 * supported reverse-proxy-auth deployment (AGENTS.md, "Environment setup")
 * turns an expired session into a 3xx to a cross-origin login page — the
 * same shape `sw.ts`'s SSO guard exists for. Default `fetch` behavior
 * FOLLOWS that redirect, and a login page with no CORS headers for this
 * origin makes the followed request reject — reporting a perfectly reachable
 * proxy as offline, forever (this hook retries on a timer). `redirect:
 * 'manual'` stops at the 3xx itself: fetch resolves with an opaque
 * `type: 'opaqueredirect'` response instead of throwing, which is exactly
 * the reachability evidence this probe is asking for — the response is never
 * read, so an opaque body is no loss.
 */
function pingReachable(signal: AbortSignal): Promise<Response> {
  return fetch(`${BASE}/me`, { method: 'GET', cache: 'no-store', redirect: 'manual', signal })
}

/**
 * A POST that survives the page going away.
 *
 * ── WHY NOT `send()` ─────────────────────────────────────────────────────────
 *
 * The commonest end of a conversation is: read the answer, close the tab. A
 * plain `fetch` is cancelled with the document, so the request most likely to be
 * lost is the one recording the LAST exchange — the interesting end of every
 * session, missing from a feature whose whole value is completeness. Losing a
 * random middle record is tolerable and visible as a gap; losing the final one
 * every time is a silent bias in the data.
 *
 * `keepalive` hands the request to the browser to finish after unload. Its cost
 * is a hard 64KB budget shared by every in-flight keepalive request, so the body
 * is measured and TRIMMED to fit rather than being allowed to fail — a truncated
 * record of the last exchange beats no record of it.
 *
 * No 401 retry: `handle401` refreshes a session and re-fetches, which cannot
 * work once the document is gone. A record lost to an expired token is a warning
 * in the console, not a reason to build a retry that only runs when the page is
 * still open.
 */
const KEEPALIVE_BUDGET = 60_000

async function keepaliveJson<T>(path: string, body: unknown): Promise<T> {
  const h = await authHeaders()
  let payload = JSON.stringify(body)
  if (payload.length > KEEPALIVE_BUDGET) {
    // Trim the two free-text fields, longest first, and SAY that it happened —
    // an answer that stops mid-sentence with no explanation reads as a bug in
    // the thing being recorded rather than in the recording.
    const b = { ...(body as Record<string, unknown>) }
    const mark = '\n\n[TRUNCATED — this record exceeded the browser’s keepalive limit]'
    const room = Math.max(400, Math.floor(KEEPALIVE_BUDGET / 2) - mark.length)
    for (const k of ['answered', 'asked']) {
      const v = b[k]
      if (typeof v === 'string' && v.length > room) b[k] = v.slice(0, room) + mark
      payload = JSON.stringify(b)
      if (payload.length <= KEEPALIVE_BUDGET) break
    }
  }
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    keepalive: true,
    headers: { 'content-type': 'application/json', ...h },
    body: payload,
  })
  if (!res.ok) throw await apiError(res)
  return jsonBody<T>(res, path)
}

/**
 * POST raw bytes (an image file) rather than JSON.
 *
 * `application/octet-stream` is deliberate: the server decides the real type
 * from the file's magic bytes and ignores this header entirely, and declaring
 * octet-stream keeps the API's app-wide `express.json` parser from trying to
 * consume the body first. A `Blob` body survives the 401-refresh retry because
 * a Blob can be read more than once — a ReadableStream could not.
 */
async function upload<T>(path: string, blob: Blob): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream', ...await authHeaders() }
  return request<T>(path, { method: 'POST', headers, body: blob })
}

// ── Profile photo ──────────────────────────────────────────────
// `enabled` is false on a self-host deployment, which has no object store —
// the UI hides the whole control rather than offering something that 501s.
export interface AvatarState {
  avatarUrl: string | null
  enabled: boolean
  /** Largest upload the server will accept, in bytes. */
  maxBytes?: number
  /** Formats accepted, decided server-side by magic bytes. */
  accept?: string[]
}

// ── Personal access tokens ─────────────────────────────────────
// Long-lived bearer credentials for non-browser clients (the /mcp endpoint,
// scripts). The raw value is returned once by createApiToken and never again;
// `prefix` is all the server can show afterwards. An OAuth connection is a row
// of the same list, with a `redirect` saying where its approval went.

/** How the server recognised a redirect: see classifyRedirect in @deckpal/db. */
export type RedirectTrust = 'verified' | 'local' | 'unverified'

export interface RedirectIdentity {
  host: string
  trust: RedirectTrust
  verifiedName: string | null
}

export interface ApiTokenRow {
  id: string
  name: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  /** Absent from a server older than migration 075; null = no expiry. */
  expiresAt?: string | null
  scope?: 'full' | 'read'
  /** Set only on an OAuth connection. */
  redirect?: RedirectIdentity | null
  /** Explicit, server-owned access to shared Deck-E improvement chats. */
  deckeImprovementRead: boolean
}

/** GET /oauth/client — the consent screen's facts. Fields past redirectUri are absent from an older server. */
export interface OAuthClientInfo {
  clientName: string
  redirectUri: string
  redirectHost?: string
  trust?: RedirectTrust
  verifiedName?: string | null
  canGrantDeckeImprovementRead?: boolean
}

// ── Money ──────────────────────────────────────────────────────
// Prices are objects: null means "no price" → render "—", never $0.
export interface Price {
  market: number | null
  currency: string
}

export interface VariantPrice {
  source: string
  sourceLabel?: string
  marketplace?: string
  currency: string
  market: number | null
  low: number | null
  mid: number | null
  high: number | null
  pricedAt: string | null
  isFallback: boolean
}

// ── Scanner (Phase 8 — perceptual-hash image → card matcher) ───
// POST /scan takes the RAW image bytes with an image/* Content-Type (never
// multipart, never JSON), so it bypasses the shared json() helpers above.
export interface ScanMatch {
  cardId: string
  name: string
  number: string
  setId: string
  setName: string
  rarity: string | null
  images: { low: string; high: string }
  distance: number
  confidence: number
}
export interface ScanResponse {
  query: { algo: string; hash: string }
  matched: boolean
  /** The top match was within the hash's bar, but its picture is shared by
   *  another printing (the server's same-art guard), so `matched` is false: the
   *  card is likely right, the printing is the reader's. Absent otherwise. */
  printingOpen?: true
  threshold: number
  indexSize: number
  matches: ScanMatch[]
  note?: string
}

// ── POST /scan/resolve — the OCR narrowing pass ───────────────────────────────
// Every field is optional and OMITTED rather than sent as null: the endpoint
// treats an absent denominator as EVIDENCE (the energy and promo sets print
// none), so a `denominator: null` on the wire would be asserting something we
// did not read. See `scan/ocr/fields.ts` for what makes each one believable.
export interface ScanResolveFields {
  name?: string
  number?: string
  denominator?: string
  setCode?: string
  /**
   * THE ESCALATION RUNG'S PAYLOAD — the card's own prose, when no printed key
   * could be read at all (2026-09-06 owner ruling; `scan/ocr/escalate.ts`).
   *
   * Normalised lines of the full-card read, top of the card first, at most 24 of
   * them and at most 80 characters each. EVIDENCE, NOT A CLAIM: unlike the four
   * fields above, nothing here has passed a believability gate — these are the
   * lines the recogniser returned with the obvious furniture stripped, and the
   * API's family-text rung is what decides whether they name a print.
   *
   * Present only when `name`, `number`, `denominator` and `setCode` are all
   * absent, which is the only state in which it is worth a round trip. A backend
   * without the family-text rung ignores the key and answers `prior-only`,
   * which is exactly what it answered before this existed — see
   * `scan/ui/ocrNarrow.ts`.
   */
  bodyLines?: string[]
}
/** `distance` and `confidence` are nullable HERE and not on `ScanMatch`: a card
 *  the ladder resolved by its printed key was never nominated by phash and has
 *  no distance. Null means "no phash opinion", which is not "distance 64". */
export interface ScanResolveMatch extends Omit<ScanMatch, 'distance' | 'confidence'> {
  distance: number | null
  confidence: number | null
  /** The image vector's cosine for this card, when the deployment runs the
   *  embedding matcher and the vector nominated it. ABSENT when the matcher is
   *  off (the server leaves the key out), null when it never nominated the card. */
  similarity?: number | null
}

/**
 * A CARD THE PICKER MAY OFFER, from either signal.
 *
 * The same shape as `ScanResolveMatch` — nullable distance and confidence —
 * because since 2026-09-07 the picker holds both kinds: the ladder's own
 * candidates, which have no phash opinion attached, and phash's ranking, which
 * is all distance. `ScanMatch` is assignable to this, so the hash's entries need
 * no conversion and keep their numbers.
 *
 * `from` is PROVENANCE and not a rank. The two kinds are shown as two groups
 * rather than interleaved, because a list sorted by Hamming distance cannot
 * honestly hold entries that have none — the rule `scan/ui/ocrNarrow.ts` has
 * always stated, now satisfied by two groups instead of by discarding the
 * ladder's candidates.
 */
export interface ScanCandidate extends ScanResolveMatch {
  /** 'read' — the resolve ladder put this card here, out of what OCR read off
   *  the card. 'search' — the reader found it in the picker's catalogue search
   *  (scan/ui/pickerSearch.ts). Absent — it came from the phash ranking. */
  from?: 'read' | 'search'
}
export interface ScanResolveResponse {
  matched: boolean
  /** The ladder is sure. Only then may a caller present this over the phash
   *  result — see CROSSWALK §7.3 for what each rung is worth. */
  confident: boolean
  /** Which rung answered. `name-family` is a NAME with no usable number — what a
   *  card in a toploader gives you — and its matches are every printing of that
   *  name. `family-text` is the escalation rung's, reached only from
   *  `fields.bodyLines` and only on a backend that has it. `vector` and
   *  `corroborated` are the IMAGE rung's, reached only when `vectorMatches` was
   *  sent AND that backend has `SCAN_EMBED_MATCH` on. A backend without either
   *  simply never returns those values, which is why nothing on this side
   *  switches exhaustively on this union: it is recorded and displayed, and the
   *  one thing branched on is `prior-only` (see `readCandidates`, which must not
   *  re-offer the hash's own list as though OCR had found it). */
  resolvedBy:
    | 'badge+number'
    | 'number+denominator'
    | 'name+number'
    | 'name+denominator'
    | 'name-family'
    | 'family-text'
    | 'vector'
    | 'corroborated'
    | 'badge+picture'
    | 'badge-set'
    | 'prior-only'
  /** The server's same-art guard turned a confident answer unconfident: the top
   *  match's picture is shared by another printing no printed key ruled out, and
   *  those printings follow it in `matches`. Absent otherwise. Recorded, never
   *  branched on — `confident: false` already sends the capture to the reader. */
  printingOpen?: true
  /** IDENTIFIED, PRINTING OPEN (2026-12-05): the family the picture (and the
   *  badge or name, where read) is sure of — a basic energy's type or a set of
   *  same-picture printings — when no printed key said which printing. Only
   *  with `printingOpen`; `matches` are its printings, in the order to offer
   *  them. The capture lands NAMED ("Lightning Energy · which printing?"). */
  open?: ScanOpenFamily
  matches: ScanResolveMatch[]
}

export interface ScanOpenFamily {
  kind: 'energy-type' | 'same-art'
  /** The row's title: "Lightning Energy", "Energy Retrieval". */
  label: string
}

/**
 * THE WHOLE BODY OF `POST /scan/resolve`, built by one function
 * (`scan/ui/resolveFields.ts`'s `toResolveBody`) rather than assembled from
 * arguments here.
 *
 * It moved out of `api.scanResolve`'s parameter list when `vectorMatches`
 * arrived, and the reason is the one the flag turns on: with the matcher OFF the
 * request this client sends must be BYTE-IDENTICAL to the one it sent before the
 * matcher was written — `{"fields":…,"priorMatches":…}`, no third key, not even
 * an empty array. That is a property of the serialised object, so the object is
 * built and tested in one pure place and this signature just posts it.
 */
export interface ScanResolveBody {
  fields: ScanResolveFields
  priorMatches: { cardId: string; distance: number }[]
  /** ABSENT, never `[]`, when there is no image evidence. See above. */
  vectorMatches?: ScanVectorMatch[]
}

// ── POST /scan/embed — the image rung (Wave 3, `SCAN_EMBED_MATCH`) ───────────
//
// Takes the RAW crop bytes exactly as `POST /scan` does — deliberately the same
// input, so one capture feeds both matchers — and answers with a cosine ranking
// out of the embedding index plus TWO confidences that must not be blended.
// 404 when the deployment does not have the matcher, which is the honest answer
// and the one `scan/ui/vectorEvidence.ts` latches on.

/** The client's read of `identityConfidence` (packages/matching). Declared here
 *  rather than imported: that package is a devDependency of this app (a test
 *  aid), and the shipped bundle must not gain a workspace runtime import to
 *  borrow three string literals. */
export interface ScanEmbedIdentity {
  level: 'confident' | 'uncertain' | 'none'
  cardId: string | null
  similarity: number
  /** Top-1 minus top-2. Null when there was only one candidate, which is NOT a
   *  margin of zero. */
  margin: number | null
  modelId: string
}
export interface ScanEmbedVariant {
  level: 'unknown'
  reason: 'no-variant-model'
  requiresUserChoice: boolean
}
export interface ScanEmbedMatch {
  cardId: string
  name: string
  number: string
  setId: string
  setName: string
  seriesId: string
  rarity: string | null
  images: { low: string; high: string }
  /** Cosine similarity in [-1, 1]. */
  similarity: number
  variantCount: number
}
export interface ScanEmbedResponse {
  /** Which vector space answered. Results across a model change are not
   *  comparable and this is the only field that says so. */
  stamp: string
  indexSize: number
  identity: ScanEmbedIdentity
  variant: ScanEmbedVariant
  matches: ScanEmbedMatch[]
  note?: string
  /** Present only when the answer came from the crop turned this many quarter
   *  turns — the server's orientation fallback for a sideways or upside-down
   *  capture (router.ts, `ROTATION_FALLBACK_MODELS`). */
  quarterTurns?: 1 | 2 | 3
}

/** The image evidence as `/scan/resolve` accepts it: the same shape and the same
 *  role as `priorMatches`, one matcher along. `similarity`, not `distance` —
 *  the endpoint validates the range (-1..1) and a value outside it "did not come
 *  from POST /scan/embed". */
export interface ScanVectorMatch {
  cardId: string
  similarity: number
}

// Response of POST /collection/cards/:cardId/have (tile-level Have/Need toggle).
export interface HaveMutationResponse {
  cardId: string
  setId: string
  card: {
    cardId: string
    variants: { variantId: number; quantity: number }[]
    ownership: { totalQuantity: number; have: boolean; need: boolean; dupe: boolean }
  }
  progress: Progress
}

// ── Series ─────────────────────────────────────────────────────
export interface SeriesSummary {
  slug: string
  tcgdexId: string
  name: string
  firstReleaseOn: string | null
  sortOrder: number
  setCount: number
  cardCount: number
  repSetId: string | null
  // A series whose sets have no upstream logo at all still gets a rep set, picked
  // by symbol — these two flags say which asset actually exists (issue #15).
  repHasLogo: boolean
  repHasSymbol: boolean
  // Per-series completion rollup: owned cards / total cards across the series.
  // OPTIONAL because the catalog is browsable signed-out — the API omits every
  // ownership field for an anonymous read rather than sending zeroes, and the
  // optionality is what forces each call site to say what it renders instead.
  progress?: { owned: number; total: number; pct: number }
}
export interface SeriesIndexResponse {
  series: SeriesSummary[]
}

export interface GoalProgress {
  owned: number
  total: number
  pct: number
  totalQuantity?: number
  setLevel?: number
}
export interface Progress {
  complete: GoalProgress
  master: GoalProgress
  grandmaster: GoalProgress
}

export interface SetSummary {
  setId: string
  slug: string
  name: string
  releasedOn: string | null
  isPromo: boolean
  printedCount: number
  secretCount: number
  cardCountTotal: number
  logoUrl: string | null
  symbolUrl: string | null
  /** Absent for an anonymous read (see SeriesSummary.progress). */
  progress?: Progress
  /**
   * Set true ONLY for an announced-but-unpublished set (apps/api's
   * `UPCOMING_SETS`). Such a row has no cards, no set page and no `progress`
   * even when signed in: `setId` is a placeholder, not a TCGdex id, so linking
   * to it would 404. Render it as the non-clickable "Coming Soon" row.
   */
  upcoming?: true
  /**
   * Present only alongside `upcoming`. A path under apps/web's `public/`,
   * because the image tier serves logos by TCGdex id and has never heard of
   * this set.
   */
  logoAssetPath?: string
}
export interface SeriesDetailResponse {
  series: { slug: string; tcgdexId: string; name: string; firstReleaseOn: string | null }
  sets: SetSummary[]
}

// ── Set detail ─────────────────────────────────────────────────
export interface CardOwnership {
  totalQuantity: number
  requiredCount: number
  ownedRequired: number
  have: boolean
  need: boolean
  dupe: boolean
}
/** The slice of a variant the set grid's count boxes render. */
export interface TileVariant {
  variantId: number
  kind: string
  displayName: string
  tier: 'standard' | 'special'
  /** Owned count. Absent for an anonymous read. */
  quantity?: number
}
export interface CardRow {
  cardId: string
  number: string
  numberSort: string
  name: string
  category: string
  rarity: string | null
  artist: string | null
  variantCount: number
  images: { low: string; high: string }
  price: Price | null
  /** Absent for an anonymous read (see SeriesSummary.progress). */
  ownership?: CardOwnership
  // Standard-tier variants with owned quantities, served inline by /sets/:setId so
  // the grid's count boxes need no per-tile request. Absent on endpoints that
  // don't supply it (lists, search), where the tiles fall back to GET /cards/:id.
  standardVariants?: TileVariant[]
  // Optional per-card routing (present on list items, which span many sets).
  seriesSlug?: string | null
  setId?: string | null
  /** The set's display name, for grids that span sets (search, species). A tile
   *  only prints it when its grid asks (`GridView showSet`). */
  setName?: string | null
  // The SPECIFIC printing this row is about, present on list items only.
  //
  // A list stores `list_item.card_variant_id`, so it has always known whether
  // you added the Holofoil or the Reverse — it just never said so, and showed
  // the catalogue's `+N Variants` badge instead, which answers a different
  // question ("this card has N other printings in existence"). Two variants of
  // one card are two separate rows in the same list, and before 2026-08-29 they
  // rendered as two identical-looking tiles.
  //
  // Declared on CardRow rather than only on ListItem because the tile, the
  // table row and the binder slot all receive `CardRow` and all three need to
  // render it; `ListItem extends CardRow`, so the field already flowed here at
  // runtime and was merely invisible to the type.
  variant?: { kind: string | null; displayName: string | null; tier: string | null; isPrimary: boolean | null }
}
export interface SetDetailResponse {
  set: {
    setId: string
    slug: string
    name: string
    series: { slug: string; name: string; tcgdexId: string }
    releasedOn: string | null
    isPromo: boolean
    printedCount: number
    secretCount: number
    cardCountTotal: number
    images: { logoUrl: string | null; symbolUrl: string | null; backgroundUrl: string | null }
    marketValueUsd: number | null
    mostExpensiveCard: { cardId: string; name: string; number: string; marketUsd: number | null } | null
  }
  /** Absent for an anonymous read (see SeriesSummary.progress). */
  progress?: Progress
  query: Record<string, unknown>
  pagination: { page: number; pageSize: number; total: number; pageCount: number }
  cards: CardRow[]
}

// ── Card detail ────────────────────────────────────────────────
export interface Variant {
  variantId: number
  kind: string
  displayName: string
  provenance: string | null
  tier: 'standard' | 'special'
  tierSource?: string
  isPrimary: boolean
  isSynthesized?: boolean
  source: string
  /** Owned count. Absent for an anonymous read. */
  quantity?: number
  buyUrl: string | null
  prices: VariantPrice[]
}
export interface CardDetailResponse {
  card: {
    cardId: string
    number: string
    printedTotal: number | null
    name: string
    category: string
    rarity: string | null
    artist: string | null
    hp: number | null
    stage: string | null
    evolvesFrom: string | null
    retreat: number | null
    regulationMark: string | null
    releasedOn: string | null
    set: { setId: string; name: string; slug: string; logoUrl: string | null; symbolUrl: string | null }
    series: { slug: string; name: string; tcgdexId: string }
    images: { low: string; high: string }
    types: string[]
    subtypes: string[]
    tags: string[]
    attacks: { name: string; cost: string | null; damage: string | null; effect: string | null }[]
    abilities: { name: string; effect: string | null }[]
    weaknesses: { type: string; value: string }[]
    resistances: { type: string; value: string }[]
    species: { speciesId: number; slug: string; name: string; generation: number }[]
  }
  variants: Variant[]
}

/** Per-card format eligibility — GET /cards/:cardId/legality. */
export interface CardLegalityResponse {
  /** The vendored legality data's own 'as of' date. */
  checkedAt: string
  formats: { format: 'standard' | 'expanded' | 'glc' | 'unlimited'; legal: boolean; reasons: string[] }[]
}

// One definition of the point shape — priceGrain.ts owns it (that module stays
// runtime-import-free); these re-exports keep every import site pointing here.
export type { PriceGrain, PriceHistoryPoint }

/**
 * Observed market price over time, one series per printing, at whatever GRAIN
 * that stretch of history still exists in.
 *
 * The points used to be `{date, value}`. Since the retention tiers landed
 * (migration 048) history is kept daily for ~30 days, weekly for ~6 months and
 * monthly forever, so every point carries the full OHLC bucket and a `grain`
 * saying which tier it came from. A DAY is a degenerate bucket —
 * `open = high = low = close`, `start = end = highOn = lowOn`, `n = 1` — so a
 * caller that only wants a line reads `close` and never branches on grain.
 *
 * The endpoint's JSDoc carries the contract for what may be ASSERTED from a
 * bucket; it matters here too, because this type is what an agent tool would
 * eventually be built on.
 */
export interface CardPriceHistoryResponse {
  currency: string
  range: ValueRange
  series: {
    variantId: number
    kind: string
    displayName: string
    tier: string | null
    points: PriceHistoryPoint[]
  }[]
}

export interface CollectionBatchResponse {
  batchId: string
  replayed: boolean
  applied: number
  unchanged: number
  items: { variantId: number; cardId: string; before: number; after: number; clamped: boolean }[]
}

// ── Collection mutations (write API) ───────────────────────────
// The set of quantities changes; the server recomputes the affected set's three
// progress goals in the same transaction and returns them authoritatively.
export interface CollectionMutationResponse {
  variantId: number
  quantity: number
  delta: number
  isFirstAcquisition: boolean
  card: {
    cardId: string
    variants: { variantId: number; quantity: number }[]
    ownership: { totalQuantity: number; have: boolean; need: boolean; dupe: boolean }
  }
  setId: string
  progress: Progress
}

// ── Lists ──────────────────────────────────────────────────────
export type ListKind = 'dynamic' | 'static' | 'pokedex_binder'
export type ListVisibility = 'private' | 'public'

export interface ListProgress {
  owned: number
  total: number
  pct: number
  copies: number
}
/**
 * A smart list's saved query (migration 050) — the addMissing spec plus
 * hand-exclusions. Present on a rule-backed dynamic list; null/absent on a
 * reference list. `setName` is resolved server-side for display.
 */
export interface ListRule {
  setId: string
  setName: string | null
  goal: 'complete' | 'master' | 'grandmaster'
  finishes: string[] | null
  rarity: string[] | null
  rarityExclude: string[] | null
  maxPriceUsd: number | null
  pricedOnly: boolean
  /** card_variant ids removed by hand ("remove" on a smart list excludes). */
  exclude: number[]
}

export interface ListSummary {
  id: string
  kind: ListKind
  name: string
  description: string | null
  visibility: ListVisibility
  isFavorite: boolean
  coverRender: string
  pocketSize: number | null
  itemCount: number
  progress: ListProgress | null
  marketValueUsd: number | null
  coverImage: { low: string; high: string } | null
  /** Up to 8 distinct cards for the index tile's mosaic, cover pick first. */
  coverImages: { low: string; high: string }[]
  /** Present on a smart list; null on a reference/static/binder list. */
  rule: ListRule | null
  ruleEvaluatedAt: string | null
  createdAt: string
  updatedAt: string
}
// A resolved list row. Extends CardRow so GridView/BinderView/TableView render it
// directly; the extra fields carry list identity + read-through/static quantities.
export interface ListItem extends CardRow {
  itemId: string
  position: number
  itemKind: 'card' | 'species'
  variantId?: number | null
  variant?: { kind: string | null; displayName: string | null; tier: string | null; isPrimary: boolean | null }
  setName?: string | null
  note?: string | null
  staticQuantity?: number | null
  ownedQuantity?: number
  dexId?: number
  generation?: number | null
}
export interface ListDetailResponse {
  list: ListSummary
  items: ListItem[]
  /** Smart lists only: the cards removed by hand, for un-excluding. */
  excluded?: { variantId: number; cardId: string; name: string; number: string }[]
}
export interface CreateListBody {
  name: string
  kind: ListKind
  description?: string | null
  visibility?: ListVisibility
  /** Making it a smart list: the saved query (kind must be 'dynamic'). */
  rule?: Partial<ListRule> | null
}
export interface UpdateListBody {
  name?: string
  description?: string | null
  visibility?: ListVisibility
  isFavorite?: boolean
  itemOrder?: string[]
  coverCardVariantId?: number | null
  /** Replace the smart list's rule; null PINS it (materialises the current
   *  evaluation into stored rows and detaches the rule). */
  rule?: Partial<ListRule> | null
}

// ── Search (used by the Add-to-List picker) ────────────────────
export interface SearchCard {
  cardId: string
  number: string
  name: string
  category: string
  rarity: string | null
  artist: string | null
  regulationMark?: string | null
  set: { setId: string; name: string }
  series: { slug: string; name: string }
  variantCount: number
  images: { low: string; high: string }
  price: Price | null
}
export interface SearchResponse {
  pagination: { page: number; pageSize: number; total: number; pageCount: number }
  cards: SearchCard[]
  /** Present when `?legal=<format>` filtered the results to that format's card
   *  pool; `rule` is the validator's own sentence for it (null: no pool limit). */
  legal?: { format: DeckFormat; rule: string | null }
}

// ── Decks (Phase 5) ────────────────────────────────────────────
export type DeckFormat = 'standard' | 'expanded' | 'glc' | 'unlimited'

export interface BattleRecord {
  wins: number
  losses: number
  ties: number
}
export interface DeckSummary {
  id: string
  name: string
  description: string | null
  formatCode: DeckFormat
  formatName: string
  glcType: string | null
  isFavorite: boolean
  coverRender: string
  coverImage: { low: string; high: string } | null
  version: number
  totalCount: number
  valueUsd: number | null
  legal: boolean
  createdAt: string
  updatedAt: string
  // Aggregate battle record over ALL versions — present on GET /decks rows only.
  record?: BattleRecord
}
export interface DeckCard {
  cardId: string
  /** Which PRINTING this row is (migration 051) — one row per variant now. */
  variantId: number
  variant: { kind: string | null; displayName: string | null; tier: string | null; isPrimary: boolean | null } | null
  name: string
  number: string
  numberSort: string | null
  category: string
  section: 'pokemon' | 'trainer' | 'energy'
  stage: string | null
  rarity: string | null
  artist: string | null
  regulationMark: string | null
  setId: string
  /** Expansion code printed on the card itself ("PBL"); null when the set has none. */
  setCode: string | null
  setName: string
  seriesSlug: string
  quantity: number
  owned: number
  have: boolean
  pinExact: boolean
  ownedAs: Array<{ setCode: string; number: string; quantity: number }>
  images: { low: string; high: string }
  price: Price | null
}
export interface DeckCounts {
  total: number
  pokemon: number
  trainer: number
  energy: number
  distinctNames: number
}
export interface Violation {
  code: string
  severity: 'error' | 'warning'
  rule: string
  message: string
  scope: string
  subject?: string
  card_ids?: number[]
  observed?: number
  allowed?: number
  delta?: number
  detail?: Record<string, unknown>
}
export interface ValidationWarning {
  code: string
  message: string
}
export interface ValidationResult {
  format: DeckFormat
  format_data_checked_at: string
  legal: boolean
  counts: { total: number; pokemon: number; trainer: number; energy: number; distinct_names: number; unresolved: number }
  violations: Violation[]
  warnings: ValidationWarning[]
}
export interface CardRef {
  cardId: string
  name: string
  number: string
  setId: string
  seriesSlug: string
  image: string
}
/** `POST /decks/save`. `deckId` edits that deck; without it, `name` creates one. */
export interface SaveDeckBody {
  deckId?: string
  name?: string
  formatCode?: DeckFormat
  cards?: Array<{ cardId: string; quantity: number }>
  versionNote?: string
  newVersion?: boolean
  idempotencyKey?: string
}
export interface DeckDetail {
  deck: DeckSummary & { strategyMd: string | null }
  counts: DeckCounts
  cards: DeckCard[]
  validation: ValidationResult
  cardRefs: Record<string, CardRef>
  glcTypes: string[]
  import?: DeckImportSummary
}
/** What `POST /decks/import` made of a pasted list (with `dryRun`, all it returns). */
export interface DeckImportFix {
  /** Zero-based physical line in the submitted decklist. Distinguishes duplicate text. */
  lineIndex: number
  original: string
  replacement: string
  card: { id: string; name: string; set: string; number: string; image?: string }
  reason: string
  confidence: 'suggested'
}
export interface DeckImportFixResult {
  fixes: DeckImportFix[]
  unfixed: string[]
}

export interface DeckImportSummary {
  source: string
  resolvedEntries: number
  distinctCards: number
  /** Cards the matched lines add up to. */
  totalCards: number
  unresolved: string[]
  /** The lines that matched no card, verbatim as pasted. */
  unresolvedLines: string[]
  /** Card-specific legality problems in the selected format. */
  formatIssues?: { cardId: string; reason: string }[]
  /** GLC type inferred from the resolved Pokémon, or unknown. */
  glcType?: string | null
  /** Pokémon whose type-dependent legality cannot yet be checked. */
  pendingTypeCardIds?: string[]
  warnings: ValidationWarning[]
  variantNote: string
}
export interface HandCard {
  cardId: string | null
  name: string
  number: string | null
  category: string | null
  isBasicPokemon: boolean
  image: string | null
}
export interface TestHand {
  seed: number
  deckSize: number
  basicPokemonCount: number
  mulligans: number
  opponentDraws: number
  mulliganChancePct: number
  hand: HandCard[]
  prizes: HandCard[]
  /** false when the hand has no Basic Pokémon and cannot be kept (absent on an older API). */
  keepable?: boolean
  note: string
}
export interface MissingCard {
  cardId: string
  name: string
  number: string
  setId: string
  missingQty: number
  unitPrice: number | null
  lineTotal: number | null
  buyUrl: string | null
  massEntry: string
  image: string
}
export interface DeckPricing {
  currency: string
  totalUsd: number | null
  ownedValueUsd: number | null
  missingValueUsd: number | null
  cards: { cardId: string; name: string; number: string; setId: string; quantity: number; owned: number; unitPrice: number | null; lineTotal: number | null; currency: string }[]
  missing: MissingCard[]
  massEntryText: string
}
/**
 * GET /sets/:setId/massentry — TCGplayer cart deep links for everything still
 * needed to finish a set at a goal. Per-user, so it is authenticated.
 *
 * Same shape family as {@link DeckMassEntry}; the extra fields are the echo of
 * what was carted (`source`, `set`, `goal`, `finishes`, the rarity filters) so
 * a caller can tell a set cart from a list cart without inspecting its own
 * request. See `apps/api/src/routes/massentry.ts` → `cartPayload`.
 */
export interface SetMassEntry {
  source: 'set'
  set: { setId: string; name: string }
  goal: Goal
  /** `null` means every finish counts — the server normalises a full selection to null. */
  finishes: string[] | null
  rarity: string[] | null
  rarityExclude: string[] | null
  /** `cards` counts distinct Mass Entry LINES, not distinct cards (kept from the original shape). */
  needed: { cards: number; items: number; unlinkable: number; exactLines: number; bestEffortLines: number }
  lines: string[]
  text: string
  urls: string[]
  exactUrls: string[]
  bestEffortUrls: string[]
  unlinkable: { name: string; number: string; setId: string; variant: string | null }[]
  warnings: string[]
  note: string
}

// GET /decks/:id/massentry — TCGplayer cart deep links for the missing cards
// (same shape family as GET /sets/:setId/massentry).
export interface DeckMassEntry {
  deck: { id: string; name: string }
  needed: { cards: number; items: number; unlinkable: number }
  lines: string[]
  text: string
  urls: string[]
  unlinkable: { name: string; number: string; setId: string; variant: string | null }[]
  warnings: string[]
  note: string
}
export interface CreateDeckBody {
  name: string
  formatCode?: DeckFormat
  glcType?: string | null
  description?: string | null
}

// ── Deck intelligence: versions, strategy, battle logs ─────────
// Per-version battle-log aggregate (`total` includes result-less logs).
export interface VersionBattleRecord extends BattleRecord {
  total: number
}
export interface DeckVersionSummary {
  version: number
  note: string | null
  source: string
  createdAt: string
  cardCount: number
  formatCode: DeckFormat
  battleLogs: VersionBattleRecord
  isCurrent: boolean
}
export interface DeckVersionsResponse {
  current: number
  versions: DeckVersionSummary[]
}
export interface SnapshotCard {
  cardId: number
  tcgdexId: string
  name: string
  quantity: number
  /** Which printing (migration 051). Absent on pre-051 snapshots. */
  variantId?: number
  variantName?: string | null
}
export interface DeckVersionDiff {
  added: { name: string; tcgdexId: string; quantity: number }[]
  removed: { name: string; tcgdexId: string; quantity: number }[]
  changed: { name: string; tcgdexId: string; from: number; to: number }[]
  /** Same card, same total, different printing mix — e.g. "2× Normal" →
   *  "1× Normal + 1× Reverse Holofoil". Absent from pre-051 responses. */
  printings?: { name: string; tcgdexId: string; from: string; to: string }[]
}
export interface DeckVersionDetail {
  version: number
  isCurrent: boolean
  formatCode: DeckFormat
  note: string | null
  source: string
  createdAt: string
  strategyMd: string | null
  cardCount: number
  cards: SnapshotCard[]
  battleLogs: VersionBattleRecord
  diff: DeckVersionDiff | null // null for v1 (nothing to diff against)
}
export interface RevertResult {
  toVersion: number
  version: number
  bumped: boolean
  skippedCards: { cardId: number; tcgdexId: string; name: string }[]
}
export type BattleResult = 'win' | 'loss' | 'tie'
/** Where a game came from (migration 084): a pasted PTCG Live log, a game the
 *  reader told Deck-E about, or anything else. Only `ptcgl` guarantees a raw log. */
export type BattleLogOrigin = 'ptcgl' | 'in_person' | 'other'
export interface BattleLogSummary {
  id: number
  deckVersion: number
  result: BattleResult | null
  opponent: string | null
  opponentDeck: string | null
  /** Normalized, countable matchup key, e.g. `dragapult-ex` (lowercase words, hyphens). */
  opponentArchetype: string | null
  origin: BattleLogOrigin
  turns: number | null
  prizes: { me: number; opponent: number } | null
  notes: string | null
  /** Deck-E's markdown analysis (≤12,000 chars), kept apart from the reader's `notes`. */
  reviewMd: string | null
  playedAt: string
  source: string
}
/** One opponent archetype's record across ALL of a deck's logs (every version, every page). */
export interface BattleArchetypeRecord {
  opponentArchetype: string
  games: number
  wins: number
  losses: number
  ties: number
  lastPlayedAt: string
}
export interface ParsedBattleLog {
  players: { me: string | null; opponent: string | null }
  confidence: 'high' | 'low'
  result: BattleResult | null
  wentFirst: 'me' | 'opponent' | null
  totalTurns: number
  prizesTaken: { me: number; opponent: number }
  knockouts: { byMe: string[]; byOpponent: string[] }
  opponentPokemon: string[]
  myPokemon: string[]
  opponentDeckGuess: string | null
}
export interface BattleLog extends BattleLogSummary {
  /** Null for a game with no log (`in_person`, and `other` when none was given). */
  rawLog: string | null
  parsed: ParsedBattleLog | null
  createdAt: string
}
/** A log in the deck's recycle bin (migration 087): restorable until purged. */
export interface DeletedBattleLog extends BattleLogSummary {
  deletedAt: string
}
export interface BattleLogsResponse {
  version: number | null
  logs: BattleLogSummary[]
  totals: VersionBattleRecord
  /** Deck-wide per-archetype record — NOT scoped by `version` or the page, newest
   *  encounter first; unclassified logs are left out. Optional only because a
   *  response from before migration 084 lacks it. */
  archetypes?: BattleArchetypeRecord[]
  pagination: { page: number; pageSize: number; total: number; pageCount: number }
}
// GET /decks/:id/logs/:logId/digest — a stored PTCG Live log read into a compact
// timeline (apps/api/src/deck/battlelog.ts `BattleDigest`). 404 for a log with no
// raw text (in-person games). Per-side fields are null when the log's owner could
// not be identified — never a guessed split.
export type BattleDigestSide = 'me' | 'opponent'
export interface BattleDigestPrizeEvent {
  /** Game turn, both players counted (1 = the first player's first turn; 0 = setup). */
  turn: number
  /** Who TOOK the prizes. */
  side: BattleDigestSide
  prizes: number
  /** The Pokémon whose Knock Out paid for them, when the log names one. */
  knockedOut: string | null
  /** Prizes taken by each side once this line had happened. */
  score: { me: number; opponent: number }
}
export interface BattleDigest {
  players: { me: string | null; opponent: string | null }
  playerNames: string[]
  confidence: 'high' | 'low'
  result: BattleResult | null
  wentFirst: BattleDigestSide | null
  totalTurns: number
  turns: { me: number; opponent: number } | null
  mulligans: { me: number; opponent: number } | null
  firstAttackTurn: { me: number | null; opponent: number | null } | null
  finalPrizes: { me: number; opponent: number } | null
  prizeTimeline: BattleDigestPrizeEvent[]
  opponentCards: { name: string; count: number }[]
  myPokemonUsed: string[]
  opponentArchetypeGuess: string | null
  endReason: 'prizes' | 'concede' | 'deck-out' | 'other'
  leadChanged: boolean
  closeGame: boolean
  unknowns: string[]
}
export interface BattleDigestResponse {
  logId: number
  deckVersion: number
  origin: BattleLogOrigin
  /** The STORED result (explicit corrections win); `digest.result` is the log text's own. */
  result: BattleResult | null
  digest: BattleDigest
}
export interface AddBattleLogBody {
  rawLog: string
  result?: BattleResult
  opponent?: string
  opponentDeck?: string
  notes?: string
  playedAt?: string
  playerName?: string
}
export interface UpdateDeckBody {
  name?: string
  description?: string | null
  formatCode?: DeckFormat
  glcType?: string | null
  isFavorite?: boolean
  coverRender?: string
}

// ── Insights / gamification (Phase 6) ──────────────────────────
// All read-only, over /insights/*. Shapes mirror apps/api/src/insights/*.
export interface TrainerLevel {
  level: number
  uniqueCards: number
  intoLevel: number
  toNext: number
  nextLevelAt: number
  fraction: number
  uniqueMode: 'cards' | 'pairs'
  totalCards: number
  uniquePairs: number
}
export interface CurrencyTotal {
  currency: string
  totalMinor: number
  total: number
  pricedVariants: number
  quantity: number
}
export interface InsightsOverview {
  trainer: TrainerLevel
  collectionValue: CurrencyTotal[]
  pokedex: { captured: number; total: number; pct: number }
}
/** One row of the harvest listing — `GET /dev/scan-flags`. */
export interface ScanFlag {
  /** The capture timestamp in epoch ms. It IS the id, and the sort key. */
  id: number
  /** Which of the pair actually exist: 'png', 'json'. A row missing one is a
   *  half-written capture, worth seeing rather than hiding. */
  files: string[]
  size: number
  uploadedAt: string
  comment: string | null
  /** Present only when the listing was asked for `meta=1`, and null for a row
   *  whose sidecar could not be read. */
  label: ScanFlagLabel | null
}

/** The verdict summary the server reads out of a row's sidecar JSON. */
export interface ScanFlagLabel {
  /** 'positive' | 'back' | 'negative' | 'unknown' — `unknown` is a row written
   *  by one of the other two producers sharing this prefix (the harness's frame
   *  flags, the scanner's reports), which are not quad labels. */
  verdict: string
  reason: string | null
  type: string | null
  source: string | null
  seededFrom: string | null
  sweepStage: string | null
  hasObj: number | null
}

export interface MeResponse {
  role?: RoleRef
  isOwner?: boolean
  accessRevision?: string
  actorCapabilities?: ActorCapabilities
  features?: FeatureAccess[]
  permissions?: string[]
  roles?: { id: string; name: string }[]
  adminReady?: boolean
  username: string
  /** True when this account may open /design in production (owner only).
   *  Retained for that gate; new surfaces should read `owner`. */
  designEditor?: boolean
  /** True when this account is the deployment's owner. Server-verified against
   *  the JWT — the owner's identity never enters this bundle. */
  owner?: boolean
  /**
   * True when this account may use Deck-E.
   *
   * A SEPARATE ANSWER FROM `owner`, and it has to be. `POST /api/chat` gates on
   * the owner PLUS `DECKE_ENTITLED_USER_IDS`, so reusing `owner` here made the
   * two gates disagree: the server would answer a turn for an entitled
   * non-owner while the browser refused to draw them a button. Found on the
   * deployed preview, where the QA account was entitled server-side and Deck-E
   * was invisible — which would have made every browser gate unrunnable by the
   * only account permitted to run them (B12).
   *
   * Computed server-side from the same function the endpoint uses, so the two
   * cannot drift again.
   */
  decke?: boolean
  /**
   * True when this account may open `/dev/quad-labeler` and write labels.
   *
   * A THIRD answer, for `decke`'s exact reason one surface over. The quad
   * training surface is the owner PLUS the QA account (2026-09-08 owner
   * ruling), so a route guard reading `owner` would hide it from the account
   * AGENTS.md B12 requires browser verification to use — and the server's own
   * gate on POST /dev/scan-flags would already have said yes. Computed
   * server-side by the same function that gate calls (`ownerGate.ts`), so the
   * two cannot drift.
   */
  labeler?: boolean
}
/**
 * The account's settings row (user_settings + migration 049's UI columns).
 * `skin`/`topbar` are null when the account never chose — the app default
 * applies. See lib/settingsSync.ts for how these meet the localStorage caches.
 */
export interface UserSettings {
  defaultGoal: 'complete' | 'master' | 'grandmaster'
  displayCurrency: string
  pricingEnabled: boolean
  showCollectionValue: boolean
  binderPocketSize: 4 | 9 | 12 | 16
  binderStackVariants: boolean
  binderAdditionalVariants: 'hide' | 'inline' | 'end'
  deckeHidden: boolean
  deckeSharePrompts: boolean
  deckeShareAll: boolean
  skin: 'premium' | 'classic' | null
  topbar: 'cover' | 'flat' | null
  seriesSortKey: 'recency' | 'az' | 'pct'
  seriesSortDir: 'asc' | 'desc'
  seriesGroupOwned: boolean
  /** The reader's PTCG Live screen name (migration 086); null until typed or learned from three logged games. */
  ptcglName?: string | null
  /** 'manual' when typed in the profile, 'auto' when learned; null when empty. */
  ptcglNameSource?: 'manual' | 'auto' | null
}

export type DeckeImprovementConsentRequest = {
  conversationId: string
  share: boolean
  shareAll?: true
  source: 'always' | 'decke_ask' | 'feedback' | 'reader'
}


// ══════════════════════════════════════════════════════════════════════════════
// Billing — the pay-what-you-want tier (migration 053; apps/api/src/billing)
// ══════════════════════════════════════════════════════════════════════════════
//
// Note what this shape does NOT contain: no Stripe customer id, no subscription
// id, no payment-method id. Those are server-side handles and the browser has
// no use for them. The card is four digits, a brand and an expiry -- the same
// display summary Stripe hands back -- and nothing else about an instrument
// ever reaches this app, because the card itself is typed into Stripe's own
// iframe and never touches DeckPal's DOM.

/** Which ask is due, if any. `null` is by far the commonest answer. */
export type SupportPromptKind = 'onboarding' | 'checkin' | 'payment_issue'

export type PaymentHistoryKind = 'support' | 'credits'
export interface PaymentHistoryItem {
  id: string
  type: string
  createdAt: string
  amountMinor: number
  currency: string
  status: 'paid' | 'authorized' | 'pending' | 'failed'
  refundedMinor: number
  disputed: boolean
  receiptUrl?: string
}
export interface PaymentHistoryPage {
  kind: PaymentHistoryKind
  items: PaymentHistoryItem[]
  nextCursor: string | null
  coverage: string
  billingAccountPresent: boolean
}

export interface BillingState {
  /**
   * False on a deployment with no Stripe -- self-host, or a preview build with
   * no keys. Not an error: the UI renders nothing at all and says nothing.
   */
  available: boolean
  /** `test` shows a badge, so "why did my real card do nothing" has an answer. */
  mode: 'test' | 'live' | 'unknown'
  /**
   * Served at runtime rather than baked in at build time, so the key in the
   * browser and the key on the server are always from the same Stripe account
   * and the same mode. See apps/api/src/billing/stripe.ts.
   */
  publishableKey: string | null
  /**
   * The one-tap amounts, in cents. NOT a constant: which ladder you get is the
   * $1 experiment's arm, decided server-side and sticky per account
   * (migration 055). Render what arrives; never hard-code a ladder here, or the
   * control and the copy can disagree about what was offered.
   */
  presetsCents: number[]
  /**
   * The ladder for a one-off gift, offered after somebody answers $0. Higher
   * anchors and no $0 rung — declining is a button, not an amount. Identical in
   * both experiment arms on purpose: one variable at a time.
   */
  oneTimePresetsCents: number[]
  /** Which arm, for support tickets and debugging. Never sent back up. */
  abVariant: 'with_1' | 'without_1' | null
  minCents: number
  maxCents: number
  support: {
    cents: number
    currency: string
    /** Stripe's own vocabulary, verbatim: active | past_due | canceled | … */
    status: string | null
    currentPeriodEnd: string | null
    cancelAtPeriodEnd: boolean
  }
  card: { brand: string | null; last4: string; expMonth: number | null; expYear: number | null } | null
  prompt: { due: SupportPromptKind | null }
  /**
   * Present only on a write, and only when the bank wants the reader to
   * authenticate the first charge. Confirming it in the browser completes the
   * subscription; ignoring it leaves an `incomplete` subscription that Stripe
   * expires within a day, having charged nobody anything.
   */
  clientSecret?: string | null
}

/** One featured card on the profile (user_showcase; slot is 1-based). */
export interface ShowcaseSlot {
  slot: number
  cardId: string
  name: string
  images: { low: string; high: string }
}

/**
 * One row of GET /me/cards — a card the caller owns at least one copy of.
 * UXC-04: this endpoint replaced a client-side derivation that fanned out one
 * request per captured Pokédex species (867 requests for a heavy collection)
 * just to answer "what do I own". One query, paged, optionally searched.
 */
export interface OwnedCard {
  cardId: string
  name: string
  images: { low: string; high: string }
  quantity: number
  price: Price | null
}
export interface OwnedCardsResponse {
  pagination: { page: number; pageSize: number; total: number; pageCount: number }
  cards: OwnedCard[]
}

export interface CollectionEvent {
  eventId: string
  occurredAt: string
  kind: string
  cardId: string
  cardName: string
  setId: string
  setName: string
  number: string
  variantId: number
  variantName: string
  quantityDelta: number
  newQuantity: number
  images: { low: string | null; high: string | null }
}
export interface CollectionEventsResponse {
  events: CollectionEvent[]
}
// One definition of the range union — insightsCaption.ts owns it (that module
// stays runtime-import-free); this re-export keeps every existing import site.
export type ValueRange = ValueRangeKey
export interface ValuePoint {
  date: string
  value: number
  valueMinor: number
}
export interface ValueDelta {
  valueMinor: number
  value: number
  pct: number | null
}
export interface ValueSeriesData {
  currency: string
  range: ValueRange
  points: ValuePoint[]
  delta: ValueDelta | null
}
export interface Mover {
  cardId: string
  variantKind: string
  name: string
  currency: string
  quantity: number
  market: number
  change: number
  changePct: number | null
}
export interface ValueResponse {
  currency: string
  range: ValueRange
  current: CurrencyTotal
  series: ValueSeriesData
  movers: Mover[]
}
export interface SpeciesSprite {
  pixel: string
  pixelShiny: string
  art: string
  artShiny: string
}
export interface SpeciesGridRow {
  speciesId: number
  slug: string
  name: string
  genus: string | null
  generation: number
  types: string[]
  cardPool: number
  // Capture state is the caller's; absent for an anonymous read.
  uniqueOwned?: number
  captured?: boolean
  level?: number
  levelLabel?: string
  shiny?: boolean
  shinyBreadth?: number
  sprite: SpeciesSprite
}
export interface SpeciesGridResponse {
  completion?: { captured: number; total: number }
  pagination: { page: number; pageSize: number; total: number; pageCount: number }
  species: SpeciesGridRow[]
}
export interface SpeciesDetailCard {
  cardId: string
  number: string
  name: string
  category: string
  rarity: string | null
  artist: string | null
  set: { setId: string; name: string }
  variantCount: number
  owned?: boolean
  ownedQuantity?: number
  images: { low: string; high: string }
  price: Price | null
}
export interface SpeciesDetailResponse {
  species: {
    speciesId: number
    slug: string
    name: string
    genus: string | null
    generation: number
    types: string[]
    cardPool: number
    uniqueOwned?: number
    captured?: boolean
    level?: number
    levelLabel?: string
    shiny?: boolean
    shinyBreadth?: number
    sprite: SpeciesSprite
  }
  cards: SpeciesDetailCard[]
}

// The raw item shape the API returns before we normalise `kind` → `itemKind`.
interface RawListItem extends Omit<ListItem, 'itemKind'> {
  kind: 'card' | 'species'
}
function normaliseItems(r: { list: ListSummary; items: RawListItem[] }): ListDetailResponse {
  return { list: r.list, items: r.items.map(({ kind, ...rest }) => ({ ...rest, itemKind: kind })) }
}

// ── Endpoints ──────────────────────────────────────────────────
/** One row in the history dropdown. */
export interface DeckeConversationSummary {
  id: string
  title: string
  turns: number
  startedAt: string
  updatedAt: string
  /**
   * The PR range this conversation ran across.
   *
   * They differ when a conversation outlived a deploy, which is exactly the
   * conversation worth opening when something changed. `null` on both means no
   * turn in it was attributable to a PR — a preview build or a local run.
   */
  buildPrMin: number | null
  buildPrMax: number | null
  buildSha: string | null
}

export interface DeckeHistoryList {
  conversations: DeckeConversationSummary[]
}

/** One recorded exchange: what was asked, what came back, and what ran. */
export interface DeckeHistoryTurn {
  seq: number
  asked: string
  answered: string
  /** `phase` is the chip's own word — ok, partial, error, declined, unknown. */
  tools: { name: string; phase: string; title: string; summary: string }[]
  buildPr: number | null
  buildSha: string | null
  at: string
  /**
   * The reader's private vote. Not part of the History response: the transcript
   * merges it in from `/decke/feedback/:id` (see `withFeedback`).
   */
  feedback?: -1 | 1 | null
  feedbackComment?: string | null
}

export interface DeckeConversation {
  id: string
  title: string
  startedAt: string
  turns: DeckeHistoryTurn[]
}

export interface DeckeImprovementMine {
  items: { conversationId: string; sharedAt: string }[]
}

/** The reader's own thumbs for one conversation, keyed by turn `seq`. */
export interface DeckeFeedbackMine {
  items: { seq: number; vote: -1 | 1 | null; comment: string | null }[]
}

export const api = {
  // Administration and credit wallet share the authenticated, tier-aware transport.
  publicDefaults: (signal?: AbortSignal) => get<{ defaults?: AppDefaults; bugReportsPublic?: boolean }>('/public-config', signal),
  // The agent playbooks (public): the same texts DeckPal's `playbook` tool returns, shown at /skill.
  playbooks: (signal?: AbortSignal) => get<{ index: string; playbooks: Array<{ name: string; text: string }> }>('/playbooks', signal),
  adminOverview: (signal?: AbortSignal) => get<{ adminReady: boolean; counts: { users?: number; suspended?: number; roles?: number; auditEvents?: number }; status: { bootstrap: string; mode: string } }>('/admin/overview', signal),
  adminUsers: (query: string, signal?: AbortSignal) => get<PageResult & { users: AdminUser[] }>('/admin/users?' + query, signal),
  adminUser: (id: string, signal?: AbortSignal) => get<{ user: AdminUser; permissions: string[]; stats: { collectionItems: number; decks: number; connectors: number } }>('/admin/users/' + encodeURIComponent(id), signal),
  adminUserRole: (id: string, roleId: string, expectedRevision: number, expectedRoleRevision: number, reason: string) => send('PUT', '/admin/users/' + encodeURIComponent(id) + '/role', { roleId, expectedRevision, expectedRoleRevision, reason }),
  adminUserStatus: (id: string, suspended: boolean, expectedRevision: number, reason: string) => send('PATCH', '/admin/users/' + encodeURIComponent(id) + '/status', { suspended, expectedRevision, reason }),
  adminRevokeTokens: (id: string, reason: string) => send('POST', '/admin/users/' + encodeURIComponent(id) + '/revoke-tokens', { reason }),
  adminRoles: (signal?: AbortSignal) => get<RoleList>('/admin/roles', signal),
  adminCreateRole: (body: { name: string; description: string; permissions: string[]; tier: number }) => send('POST', '/admin/roles', body),
  adminUpdateRole: (id: string, body: { name: string; description: string; permissions: string[]; expectedRevision: number }) => send('PATCH', '/admin/roles/' + encodeURIComponent(id), body),
  adminDeleteRole: (id: string, expectedRevision: number) => send('DELETE', '/admin/roles/' + encodeURIComponent(id), { expectedRevision }),
  adminSettings: (signal?: AbortSignal) => get<{ settings: AppDefaults; revision: number; updatedAt: string }>('/admin/settings', signal),
  adminSaveSettings: (settings: AppDefaults, expectedRevision: number) => send('PUT', '/admin/settings', { settings, expectedRevision }),
  adminAudit: (query: string, signal?: AbortSignal) => get<PageResult & { events: AuditEvent[] }>('/admin/audit?' + query, signal),
  adminCreditSettings: (signal?: AbortSignal) => get<CreditSettings>('/admin/credits/settings', signal),
  adminSaveCreditSettings: (policy: CreditPolicy, expectedRevision: number) => send('PUT', '/admin/credits/settings', { policy, expectedRevision }),
  adminCreditPacks: (signal?: AbortSignal) => get<{ packs: CreditPack[] }>('/admin/credits/packs', signal),
  adminSaveCreditPack: (id: string | null, body: { name: string; credits: number; priceCents: number; currency: 'usd'; active: boolean; expectedRevision?: number }) => send(id ? 'PATCH' : 'POST', '/admin/credits/packs' + (id ? '/' + encodeURIComponent(id) : ''), body),
  adminCreditSummary: (days: number, signal?: AbortSignal) => get<CreditSummary>('/admin/credits/summary?days=' + days, signal),
  adminCreditOrders: (query: string, signal?: AbortSignal) => get<PageResult & { orders: AdminCreditOrder[] }>('/admin/credits/orders?' + query, signal),
  adminCreditPaymentStatus: (signal?: AbortSignal) => get<{ ready: boolean; reason: string | null; requiredEvents: string[]; checkedAt: string }>('/admin/credits/payment-status?refresh=true', signal),
  adminResolveCreditHold: (id: string, reason: string) => send('POST', '/admin/credits/users/' + encodeURIComponent(id) + '/resolve-hold', { reason }),
  adminUserCredits: (id: string, signal?: AbortSignal, offset = 0) => get<PageResult & { balance: number; debt: number; purchaseHold: boolean; events?: CreditEvent[] }>('/admin/credits/users/' + encodeURIComponent(id) + '?limit=25&offset=' + offset, signal),
  adminAdjustCredits: (id: string, delta: number, reason: string, idempotencyKey: string) => send('POST', '/admin/credits/users/' + encodeURIComponent(id) + '/adjustments', { delta, reason, idempotencyKey }),
  creditWallet: (signal?: AbortSignal) => get<Wallet>('/me/credits', signal),
  creditEvents: (offset: number, signal?: AbortSignal) => get<PageResult & { events: CreditEvent[] }>('/me/credits/events?limit=25&offset=' + offset, signal),
  creditCheckout: (packId: string, idempotencyKey: string) => send<{ url: string; orderId: string }>('POST', '/me/credits/checkout', { packId, idempotencyKey }),
  creditOrder: (id: string, signal?: AbortSignal) => get<CreditOrder>('/me/credits/orders/' + encodeURIComponent(id), signal),

  // ── DECK-E'S TRANSCRIPT HISTORY ───────────────────────────────────────────
  //
  // Gated server-side to the accounts that have Deck-E at all, so every one of
  // these throws for anybody else rather than returning an empty list — an
  // empty list would claim the feature exists for you and you simply have not
  // used it.
  deckeHistoryRecord: (body: {
    exchangeId: string
    conversationId: string
    seq: number
    asked: string
    answered: string
    tools: {
      name: string
      phase: string
      title: string
      summary: string
      /** What the call carried, already bounded server-side. See `decke/toolArgs.ts`. */
      args?: Record<string, unknown>
    }[]
    /** Why the last leg stopped. Absent means the server did not say. */
    finishReason?: string
  }) => keepaliveJson<{ ok: true; recorded: boolean }>('/decke/history', body),
  deckeHistoryList: (signal?: AbortSignal) =>
    get<DeckeHistoryList>('/decke/history', signal),
  deckeHistoryOne: (id: string, signal?: AbortSignal) =>
    get<DeckeConversation>(`/decke/history/${encodeURIComponent(id)}`, signal),
  deckeHistoryDelete: (id: string) =>
    send<{ ok: true }>('DELETE', `/decke/history/${encodeURIComponent(id)}`),
  deckeImprovementConsent: (body: DeckeImprovementConsentRequest) =>
    send<{ status: 'shared' | 'declined'; source: 'always' | 'decke_ask' | 'feedback' | 'reader' }>('POST', '/decke/improvement/consent', body),
  deckeImprovementMine: (signal?: AbortSignal) =>
    get<DeckeImprovementMine>('/decke/improvement/mine', signal),
  deckeFeedbackMine: (conversationId: string, signal?: AbortSignal) =>
    get<DeckeFeedbackMine>(`/decke/feedback/${encodeURIComponent(conversationId)}`, signal),
  deckeImprovementRevoke: (conversationId: string) =>
    send<{ revoked: true }>('DELETE', `/decke/improvement/consent/${encodeURIComponent(conversationId)}`),
  deckeFeedback: (body: { conversationId: string; seq: number; vote: -1 | 1 | null; comment: string; share: boolean }) =>
    send<{ saved: true; shared: boolean }>('PUT', '/decke/feedback', body),
  deckeTelemetry: (body: {
    conversationId: string
    seq: number
    batch: number
    events: { at: string; kind: string; payload: Record<string, unknown> }[]
  }) => send<{ recorded: boolean }> ('POST', '/decke/telemetry', body),

  series: (signal?: AbortSignal) => get<SeriesIndexResponse>('/series', signal),
  seriesDetail: (slug: string, signal?: AbortSignal) =>
    get<SeriesDetailResponse>(`/series/${encodeURIComponent(slug)}`, signal),
  set: (setId: string, params: URLSearchParams, signal?: AbortSignal) =>
    get<SetDetailResponse>(`/sets/${encodeURIComponent(setId)}?${params.toString()}`, signal),
  /**
   * A set's FULL card list, following `pagination.pageCount` past the API's
   * single-request cap (250 — `clampInt` in `apps/api/src/routes/sets.ts`).
   *
   * 9 sets today (Ascended Heroes at 295, SWSH Promos at 307, …) have more
   * cards than that cap, and `api.set()` alone silently returns only the
   * first page — the highest numbers, where the chase rares sit, never come
   * back (UXC-01). `pagination.total`/`pageCount` on page 1 are already
   * correct regardless of how many cards page 1 itself carries, so this
   * fetches page 1, asks `remainingPages` whether there's more, and — for
   * those 9 sets only — fetches the rest in parallel with the same filters
   * before concatenating `cards`. One extra request, only when the set needs
   * it; every other set is unaffected.
   */
  setAllCards: async (setId: string, params: URLSearchParams, signal?: AbortSignal): Promise<SetDetailResponse> => {
    const first = await api.set(setId, params, signal)
    const rest = remainingPages(first.pagination)
    if (rest.length === 0) return first
    const pages = await Promise.all(
      rest.map((page) => {
        const p = new URLSearchParams(params)
        p.set('page', String(page))
        return api.set(setId, p, signal)
      }),
    )
    return { ...first, cards: [...first.cards, ...pages.flatMap((r) => r.cards)] }
  },
  /**
   * A TCGplayer cart deep link for everything still needed to finish a set.
   *
   * `finishes` is the variant scope for master/grandmaster; pass `null` (or the
   * full set of finishes, which the server normalises to null) to count every
   * printing. It is meaningless for `complete`, where any one printing finishes
   * a card, so callers pass null there.
   *
   * Route parity note: this is the SET twin of `deckMassEntry`, and it exists
   * because `PurchaseSetMenu` used to hand-roll the fetch — with the self-host
   * base path, no `Authorization` header and no 401 refresh, so the whole
   * feature was dead on cloud (#89, and #113 which is the user-visible half).
   */
  setMassEntry: (setId: string, goal: Goal, finishes: readonly string[] | null, signal?: AbortSignal) => {
    const params = new URLSearchParams({ goal })
    for (const f of finishes ?? []) params.append('finish', f)
    return get<SetMassEntry>(`/sets/${encodeURIComponent(setId)}/massentry?${params.toString()}`, signal)
  },
  card: (cardId: string, signal?: AbortSignal) =>
    get<CardDetailResponse>(`/cards/${encodeURIComponent(cardId)}`, signal),
  // Set an absolute owned quantity for a variant. Idempotent — the reason every
  // counter uses it (lib/collectionWrites.ts).
  setVariantQuantity: (variantId: number, quantity: number, signal?: AbortSignal) =>
    send<CollectionMutationResponse>('PATCH', `/collection/variants/${variantId}`, { quantity }, signal),
  // Tile-level Have/Need toggle by card id (owns/zeroes the primary variant).
  /**
   * MANY variants, ONE transaction — the endpoint a pack haul belongs in.
   *
   * The per-variant endpoints are the right shape for a stepper click and the
   * wrong one for a rip: called in a loop they cost ~0.65 s each, which put a
   * 99-item batch past the serverless wall clock and inflated quantities up to
   * 4x when the caller retried a request that had actually half-succeeded. See
   * `apps/api/src/routes/collection.ts` and `API.md`.
   */
  collectionBatch: (
    items: { variantId: number; delta?: number; quantity?: number }[],
    opts: { source?: string; note?: string; idempotencyKey?: string; signal?: AbortSignal } = {},
  ) => {
    const { signal, ...rest } = opts
    return send<CollectionBatchResponse>('POST', '/collection/batch', { items, ...rest }, signal)
  },

  setCardHave: (cardId: string, have: boolean) =>
    send<HaveMutationResponse>('POST', `/collection/cards/${encodeURIComponent(cardId)}/have`, { have }),

  // Scanner — POST raw image bytes, get ranked perceptual-hash matches.
  scan: async (bytes: ArrayBuffer, contentType: string, k = 5, quality: 'low' | 'high' = 'low', signal?: AbortSignal): Promise<ScanResponse> => {
    const params = new URLSearchParams({ k: String(k), quality })
    const auth = await authHeaders()
    return request<ScanResponse>(`/scan?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': contentType || 'application/octet-stream', ...auth },
      body: bytes,
      signal,
    })
  },
  /**
   * Narrow a scan with what on-device OCR could read off the card.
   *
   * Runs AFTER `scan`, never instead of it, and never on the capture path:
   * the OCR read is projected at 1.8-3.4 s on the owner's iPhone against a
   * 0.67 s capture, so this is a second, later answer that re-ranks the first
   * one (bakeoff REPORT.md §6.3).
   *
   * `signal` is not optional in practice — `request` sets no timeout of its own,
   * and this call is fired from a capture that has already completed, so nothing
   * downstream is holding a deadline over it. Callers pass one.
   */
  scanResolve: (body: ScanResolveBody, signal?: AbortSignal) =>
    send<ScanResolveResponse>('POST', '/scan/resolve', body, signal),

  /**
   * The image rung — the same raw crop bytes `scan` takes, a cosine ranking out.
   *
   * Runs in PARALLEL with the OCR read and, like it, is never on the capture
   * path: round 10 measured this route at 733-824 ms warm and 4.6-7.6 s COLD on
   * a fresh function instance, and a route with that profile cannot be waited on
   * by anything a reader is watching. `scan/ui/vectorEvidence.ts` holds the
   * budget that gives up on it.
   *
   * 404 on a deployment without `SCAN_EMBED_MATCH`, which is the ordinary case
   * against the live backend and is latched for the session rather than
   * rediscovered per capture.
   */
  scanEmbed: async (
    bytes: ArrayBuffer,
    contentType: string,
    k = 5,
    signal?: AbortSignal,
  ): Promise<ScanEmbedResponse> => {
    const auth = await authHeaders()
    return request<ScanEmbedResponse>(`/scan/embed?k=${k}`, {
      method: 'POST',
      headers: { 'Content-Type': contentType || 'application/octet-stream', ...auth },
      body: bytes,
      signal,
    })
  },

  /** GET /scan/warm — load the identity model on the server before the first
   *  capture needs it. Fire-and-forget: the answer is a status for the log. */
  scanWarm: (signal?: AbortSignal) =>
    get<{ embed: 'warm' | 'off' | 'error'; ms?: number; loadMs?: number }>('/scan/warm', signal),

  // The scanner's evidence channel — a captured frame + its detection state,
  // for the fix bench. Same endpoint `/dev/scan-harness`'s `uploadFlag()`
  // posts to (that page is a same-origin srcdoc iframe using a cookie
  // instead, since it has no access to this module's bearer token); the
  // owner-gated route decides visibility, this is just the typed call.
  scanFlag: (png: string, meta: Record<string, unknown>) =>
    send<{ id: string }>('POST', '/dev/scan-flags', { png, meta }),
  /**
   * The harvest listing. `meta` asks the server to read each row's sidecar and
   * report its verdict — one extra fetch per row, so it is opt-in and only the
   * harvest view asks for it.
   */
  scanFlagList: (opts: { limit?: number; meta?: boolean } = {}, signal?: AbortSignal) => {
    const q = new URLSearchParams()
    if (opts.limit) q.set('limit', String(opts.limit))
    if (opts.meta) q.set('meta', '1')
    const qs = q.toString()
    return get<{ flags: ScanFlag[] }>(`/dev/scan-flags${qs ? `?${qs}` : ''}`, signal)
  },
  /** PERMANENT — removes the frame, its label and its comment. No recycle bin;
   *  see the route's own comment for why there deliberately is not one. */
  scanFlagDelete: (id: number) => send<{ ok: true; id: number; removed: string[] }>('DELETE', `/dev/scan-flags/${id}`),
  // ── the labeler's pending-photo queue (apps/api/src/dev/scanQueue.ts) ────
  //
  // SERVER-BACKED since 2026-09-10, because the IndexedDB one could only be
  // worked on the device that filled it — photos added on a laptop were absent
  // on a phone, which is the workflow the queue exists for.
  /** Upload one pending photo. The server stamps the id, so two devices filling
   *  one queue still produce a single coherent order. */
  scanQueueAdd: (body: { jpg: string; name: string; source: 'camera' | 'upload'; repairOf?: number }) =>
    send<{ ok: true; id: number; name: string; source: string; addedAt: string }>('POST', '/dev/scan-queue', body),
  scanQueueList: (signal?: AbortSignal) =>
    get<{ photos: Array<{ id: number; name: string; source: 'camera' | 'upload'; addedAt: string; size: number }> }>(
      '/dev/scan-queue',
      signal,
    ),
  /** Labelling suggestions for queued photos, keyed by photo id
   *  (apps/api/src/dev/queueSuggestions.ts). A suggestion is never a label. */
  scanQueueSuggestions: (signal?: AbortSignal) =>
    get<{ suggestions: Record<string, import('../scan/labeler/types').QuadSuggestion> }>('/dev/scan-queue/suggestions', signal),
  /** Move a batch of captures written before 2026-09-28 out of the public
   *  bucket into the private one, and say how many are left. Driven by
   *  `scan/labeler/captureMigration.ts`; see the route for the guarantees. */
  scanCaptureMigrate: () =>
    send<{ ok: true; listed: number; moved: number; preserved: number; gone: number; failed: number; remaining: number; done: boolean }>(
      'POST',
      '/dev/scan-queue/migrate-captures',
      {},
    ),
  /** Remove one — labelled, or discarded. Absent is not an error server-side:
   *  two devices can finish the same photo. */
  scanQueueDelete: (id: number, repairCleanup = false) =>
    send<{ ok: true; id: number; removed: string[] }>('DELETE', `/dev/scan-queue/${id}${repairCleanup ? '?repairCleanup=1' : ''}`),
  /** A queued photo's bytes, through the authenticated pipeline for
   *  `scanFlagBlob`'s reason: a browser-initiated `<img>` request carries no
   *  Authorization header and would 403 at the gate. */
  /** A shared Deck-E chat as Markdown, for pasting into an agent or an issue. */
  adminDeckeImprovementMarkdown: async (id: string): Promise<string> => {
    const headers = await authHeaders()
    const path = `/admin/decke-improvement/${encodeURIComponent(id)}?format=markdown`
    let res = await fetch(`${BASE}${path}`, { headers })
    if (res.status === 401) {
      const retry = await handle401(path, { headers })
      if (retry) res = retry
    }
    if (!res.ok) throw await apiError(res)
    return res.text()
  },
  scanQueueBlob: async (id: number, signal?: AbortSignal): Promise<Blob> => {
    const headers = await authHeaders()
    const path = `/dev/scan-queue/${id}.jpg`
    let res = await fetch(`${BASE}${path}`, { headers, signal })
    if (res.status === 401) {
      const retry = await handle401(path, { headers, signal })
      if (retry) res = retry
    }
  if (!res.ok) throw await apiError(res)
    return res.blob()
  },

  /**
   * One stored object's bytes, through the API's own gate.
   *
   * ── WHY THIS IS A FETCH AND NOT A URL ──────────────────────────────────
   *
   * It used to be `scanFlagFileUrl`, handed straight to `<img src>` and to an
   * `<a href>`. That could never work on production and every thumbnail in the
   * harvest was a broken image: the route sits behind
   * `labelerOnlyInProduction`, which reads the VERIFIED JWT subject, and a
   * browser-initiated `<img>` or link navigation sends cookies — never the
   * `Authorization: Bearer` header this API authenticates with. Measured
   * against the deployed endpoint: 403 on every request.
   *
   * So the bytes come back through the same authenticated pipeline as every
   * other call, and the caller turns them into a `blob:` URL it owns and
   * revokes. Going through the gate is still the point — an un-entitled
   * account gets a 403 for the image exactly as it does for the listing —
   * it just has to be a request that can prove who is asking.
   */
  scanFlagBlob: async (id: number, ext: 'png' | 'json', signal?: AbortSignal): Promise<Blob> => {
    const headers = await authHeaders()
    let res = await fetch(`${BASE}/dev/scan-flags/${id}.${ext}`, { headers, signal })
    if (res.status === 401) {
      const retry = await handle401(`/dev/scan-flags/${id}.${ext}`, { headers, signal })
      if (retry) res = retry
    }
  if (!res.ok) throw await apiError(res)
    return res.blob()
  },

  // PDF paths are relative to BASE and are fetched with auth by downloadPdf.
  // A browser link cannot attach the Bearer header these routes require.
  deckPdfPath: (id: string) => `/decks/${encodeURIComponent(id)}/pdf`,
  listPdfPath: (id: string) => `/lists/${encodeURIComponent(id)}/pdf`,
  setChecklistPdfPath: (setId: string) => `/sets/${encodeURIComponent(setId)}/checklist.pdf`,

  /**
   * Fetch a PDF with the signed-in session, then save the blob through a
   * temporary download anchor. A link navigation sends no Bearer header;
   * opening a blob tab after the fetch is popup-blocked by iOS Safari.
   */
  downloadPdf: async (path: string, filename: string): Promise<void> => {
    const headers = await authHeaders()
    let res = await fetch(`${BASE}${path}`, { headers })
    if (res.status === 401) {
      const retry = await handle401(path, { headers })
      if (retry) res = retry
    }
    if (!res.ok) throw await apiError(res)
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    // The tab that just downloaded this still holds the object URL; a
    // session that prints ten checklists should not pin ten blobs in memory
    // forever. 60s comfortably outlives the download itself.
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  },

  // Lists
  lists: (signal?: AbortSignal) => get<{ lists: ListSummary[] }>('/lists', signal),
  /** The recycle bin: lists that were deleted but are still restorable (migration 038). */
  deletedLists: (signal?: AbortSignal) => get<{ lists: ListSummary[] }>('/lists?deleted=true', signal),
  list: async (id: string, signal?: AbortSignal) =>
    normaliseItems(await get<{ list: ListSummary; items: RawListItem[] }>(`/lists/${encodeURIComponent(id)}`, signal)),
  createList: (body: CreateListBody) => send<{ list: ListSummary }>('POST', '/lists', body),
  updateList: (id: string, body: UpdateListBody, signal?: AbortSignal) =>
    send<{ list: ListSummary }>('PATCH', `/lists/${encodeURIComponent(id)}`, body, signal),
  /** Reversible by default; `purge` is the deliberate no-undo path. */
  deleteList: (id: string, signal?: AbortSignal) =>
    send<{ deleted: string; restorable: boolean }>('DELETE', `/lists/${encodeURIComponent(id)}`, undefined, signal),
  purgeList: (id: string, signal?: AbortSignal) =>
    send<{ purged: string }>('DELETE', `/lists/${encodeURIComponent(id)}?purge=true`, undefined, signal),
  restoreList: (id: string, signal?: AbortSignal) =>
    send<{ restored: string; list: ListSummary }>('POST', `/lists/${encodeURIComponent(id)}/restore`, undefined, signal),
  addListItem: (id: string, body: { cardVariantId?: number; dexId?: number; staticQuantity?: number; note?: string }, signal?: AbortSignal) =>
    send<{ itemId: string | null; alreadyPresent: boolean; list: ListSummary }>('POST', `/lists/${encodeURIComponent(id)}/items`, body, signal),
  removeListItem: (id: string, itemId: string, signal?: AbortSignal) =>
    send<{ deleted: string; list: ListSummary | null }>('DELETE', `/lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`, undefined, signal),
  searchCards: (params: URLSearchParams, signal?: AbortSignal) =>
    get<SearchResponse>(`/search?${params.toString()}`, signal),

  /**
   * The collection activity log, newest first.
   *
   * It is an ACTIVITY FEED, not an owned-cards table — removals and
   * quantity-decreases appear alongside acquisitions, and a card bought a year
   * ago with no activity since will not appear at all. That makes it the wrong
   * answer to "what does this user own" and the right answer to "what did they
   * just add", which is the question Deck-E's stash flight asks. Callers that
   * want acquisitions must filter on `quantityDelta > 0`.
   */
  collectionEvents: (limit = 50, signal?: AbortSignal) =>
    get<CollectionEventsResponse>(`/collection/events?limit=${limit}`, signal),

  // Decks
  decks: (signal?: AbortSignal) => get<{ decks: DeckSummary[] }>('/decks', signal),
  /** The recycle bin: decks that were deleted but are still restorable (migration 038). */
  deletedDecks: (signal?: AbortSignal) => get<{ decks: DeckSummary[] }>('/decks?deleted=true', signal),
  deck: (id: string, signal?: AbortSignal) => get<DeckDetail>(`/decks/${encodeURIComponent(id)}`, signal),
  createDeck: (body: CreateDeckBody) => send<DeckDetail>('POST', '/decks', body),
  updateDeck: (id: string, body: UpdateDeckBody, signal?: AbortSignal) =>
    send<DeckDetail>('PATCH', `/decks/${encodeURIComponent(id)}`, body, signal),
  /** Reversible by default; `purge` also destroys version history and battle logs. */
  deleteDeck: (id: string, signal?: AbortSignal) =>
    send<{ deleted: string; restorable: boolean }>('DELETE', `/decks/${encodeURIComponent(id)}`, undefined, signal),
  purgeDeck: (id: string, signal?: AbortSignal) =>
    send<{ purged: string }>('DELETE', `/decks/${encodeURIComponent(id)}?purge=true`, undefined, signal),
  restoreDeck: (id: string, signal?: AbortSignal) =>
    send<{ restored: string }>('POST', `/decks/${encodeURIComponent(id)}/restore`, undefined, signal),
  importDeck: (body: { text: string; formatCode?: DeckFormat; glcType?: string | null; name?: string; source?: 'ptcgl' | 'massentry' }) =>
    send<DeckDetail>('POST', '/decks/import', body),
  /**
   * The whole-list write `save_deck` uses: resolves every card first, then one
   * transaction. An edit changes only the cards that changed, so printings and
   * pins survive. `newVersion` (edits only) lands a changed list as the deck's
   * next version even when the current one has no battle logs; `bumped` says
   * whether it did.
   */
  saveDeck: (body: SaveDeckBody) => send<DeckDetail & { replayed: boolean; bumped?: boolean }>('POST', '/decks/save', body),
  /** The same import resolved WITHOUT creating anything, so unmatched lines can be shown first. */
  checkDeckImport: (body: { text: string; formatCode?: DeckFormat; source?: 'ptcgl' | 'massentry' }, signal?: AbortSignal) =>
    send<{ import: DeckImportSummary }>('POST', '/decks/import', { ...body, dryRun: true }, signal),
  fixDeckImport: (body: { text: string; formatCode: DeckFormat }) =>
    send<DeckImportFixResult>('POST', '/decks/import/fix', body),
  // variantId (migration 051): which printing. Omitted = the card's primary
  // variant on add; on set the server targets the card's single deck row when
  // there is exactly one and 400s when several printings would be ambiguous —
  // so pass it whenever the row is known. Setting 0 removes the printing, which
  // is how the builder removes one: an absolute write is safe to retry.
  addDeckCard: (id: string, cardId: string, quantity = 1, variantId?: number, signal?: AbortSignal) =>
    send<DeckDetail>('POST', `/decks/${encodeURIComponent(id)}/cards`, { cardId, quantity, ...(variantId != null ? { variantId } : {}) }, signal),
  setDeckCardQuantity: (id: string, cardId: string, quantity: number, variantId?: number, signal?: AbortSignal, pinExact?: boolean) =>
    send<DeckDetail>('PATCH', `/decks/${encodeURIComponent(id)}/cards/${encodeURIComponent(cardId)}`, {
      quantity,
      ...(variantId != null ? { variantId } : {}),
      ...(pinExact !== undefined ? { pinExact } : {}),
    }, signal),
  setDeckCardPin: (id: string, cardId: string, variantId: number, pinExact: boolean, signal?: AbortSignal) =>
    send<DeckDetail>('PATCH', `/decks/${encodeURIComponent(id)}/cards/${encodeURIComponent(cardId)}`, {
      variantId,
      pinExact,
    }, signal),
  removeDeckCard: (id: string, cardId: string, variantId?: number) =>
    send<DeckDetail>(
      'DELETE',
      `/decks/${encodeURIComponent(id)}/cards/${encodeURIComponent(cardId)}${variantId != null ? `?variant=${variantId}` : ''}`,
    ),
  validateDeck: (id: string, format?: DeckFormat, signal?: AbortSignal) =>
    get<{ validation: ValidationResult; cardRefs: Record<string, CardRef> }>(
      `/decks/${encodeURIComponent(id)}/validate${format ? `?format=${format}` : ''}`,
      signal,
    ),
  exportDeck: (id: string, format: 'ptcgl' | 'massentry' = 'ptcgl', signal?: AbortSignal) =>
    get<{ format: string; text: string; warnings: { code: string; message: string; cardId: string }[] }>(
      `/decks/${encodeURIComponent(id)}/export?format=${format}`,
      signal,
    ),
  testHand: (id: string, seed?: number, signal?: AbortSignal) =>
    get<TestHand>(`/decks/${encodeURIComponent(id)}/testhand${seed !== undefined ? `?seed=${seed}` : ''}`, signal),
  deckPricing: (id: string, signal?: AbortSignal) => get<DeckPricing>(`/decks/${encodeURIComponent(id)}/pricing`, signal),
  deckMassEntry: (id: string, signal?: AbortSignal) => get<DeckMassEntry>(`/decks/${encodeURIComponent(id)}/massentry`, signal),

  // Deck intelligence — strategy guide, version history, battle logs.
  // Strategy edits never bump the version; null / '' clears the guide.
  setDeckStrategy: (id: string, strategyMd: string | null) =>
    send<DeckDetail>('PUT', `/decks/${encodeURIComponent(id)}/strategy`, { strategyMd }),
  deckVersions: (id: string, signal?: AbortSignal) =>
    get<DeckVersionsResponse>(`/decks/${encodeURIComponent(id)}/versions`, signal),
  deckVersion: (id: string, version: number, signal?: AbortSignal) =>
    get<DeckVersionDetail>(`/decks/${encodeURIComponent(id)}/versions/${version}`, signal),
  // Non-destructive: applies the old snapshot as a NEW version (history is kept).
  revertDeck: (id: string, body: { toVersion: number; includeStrategy?: boolean; note?: string }) =>
    send<DeckDetail & { revert: RevertResult }>('POST', `/decks/${encodeURIComponent(id)}/revert`, body),
  battleLogs: (id: string, params?: { version?: number; page?: number; pageSize?: number }, signal?: AbortSignal) => {
    const q = new URLSearchParams()
    if (params?.version != null) q.set('version', String(params.version))
    if (params?.page != null) q.set('page', String(params.page))
    if (params?.pageSize != null) q.set('pageSize', String(params.pageSize))
    const qs = q.toString()
    return get<BattleLogsResponse>(`/decks/${encodeURIComponent(id)}/logs${qs ? `?${qs}` : ''}`, signal)
  },
  battleLog: (id: string, logId: number, signal?: AbortSignal) =>
    get<{ log: BattleLog }>(`/decks/${encodeURIComponent(id)}/logs/${logId}`, signal),
  battleDigest: (id: string, logId: number, signal?: AbortSignal) =>
    get<BattleDigestResponse>(`/decks/${encodeURIComponent(id)}/logs/${logId}/digest`, signal),
  addBattleLog: (id: string, body: AddBattleLogBody) =>
    send<{ log: BattleLog; attachedToVersion: number }>('POST', `/decks/${encodeURIComponent(id)}/logs`, body),
  patchBattleLog: (id: string, logId: number, body: { result?: BattleResult | null; opponent?: string | null; opponentDeck?: string | null; notes?: string | null; playedAt?: string }) =>
    send<{ log: BattleLog }>('PATCH', `/decks/${encodeURIComponent(id)}/logs/${logId}`, body),
  /** Reversible since migration 087: the log moves to the deck's recycle bin. */
  deleteBattleLog: (id: string, logId: number) =>
    send<{ deleted: number; restorable: boolean }>('DELETE', `/decks/${encodeURIComponent(id)}/logs/${logId}`),
  /** The deck's recycle bin, newest first (at most 200). */
  deletedBattleLogs: (id: string, signal?: AbortSignal) =>
    get<{ logs: DeletedBattleLog[] }>(`/decks/${encodeURIComponent(id)}/logs/deleted`, signal),
  /** Back with the same id, on the same deck version. */
  restoreBattleLog: (id: string, logId: number, signal?: AbortSignal) =>
    send<{ log: BattleLog }>('POST', `/decks/${encodeURIComponent(id)}/logs/${logId}/restore`, undefined, signal),
  /** The no-undo path: a live log or one in the bin, gone for good. */
  purgeBattleLog: (id: string, logId: number, signal?: AbortSignal) =>
    send<{ deleted: number; restorable: false }>('DELETE', `/decks/${encodeURIComponent(id)}/logs/${logId}?purge=true`, undefined, signal),

  // Signed-in identity — real username, not the JWT's (often-empty) metadata.
  adminAiOverride: (id: string, signal?: AbortSignal) => get<AiOverride>('/admin/users/' + encodeURIComponent(id) + '/ai-override', signal),
  adminSetAiOverride: (id: string, body: { expectedRevision: number; unlimited: boolean; markupBps: number | null; reason: string }) => send<AiOverride>('PUT', '/admin/users/' + encodeURIComponent(id) + '/ai-override', body),
  adminCostObservations: (params: string, signal?: AbortSignal) => get<CostObservations>('/admin/ai-usage/observations?' + params, signal),
  adminAiUsage: (params: string, signal?: AbortSignal) => get<AiUsagePage>('/admin/ai-usage?' + params, signal),
  adminAiRequest: (id: string, signal?: AbortSignal) => get<AiUsageDetail>('/admin/ai-usage/requests/' + encodeURIComponent(id), signal),
  /** Content-free cost rollup for every conversation, shared or not. */
  adminAiConversationCosts: <T>(params: string, signal?: AbortSignal) => get<T>('/admin/ai-usage/conversations?' + params, signal),
  /** Shared Deck-E chats (pseudonymised), using the SQL reader's bucketed shape. */
  adminDeckeImprovementList: (params: string, signal?: AbortSignal) => get<DeckeImprovementList>('/admin/decke-improvement?' + params, signal),
  adminDeckeImprovement: (id: string, signal?: AbortSignal) => get<DeckeImprovementDetail>('/admin/decke-improvement/' + encodeURIComponent(id), signal),
  /** Knowledge notes waiting for (or past) review; needs knowledge.review in a browser session. */
  adminKnowledgeNotes: (params: string, signal?: AbortSignal) => get<KnowledgeQueue>('/admin/knowledge?' + params, signal),
  adminReviewKnowledgeNote: (id: number, body: { decision: 'approved' | 'rejected'; reason: string }) =>
    send<{ note: KnowledgeNote }>('POST', `/admin/knowledge/${id}/review`, body),
  adminAiConversation: (id: string, params: string, signal?: AbortSignal) => get<{ items: AiUsageDetail[]; total: number; limit: number; offset: number }>('/admin/ai-usage/conversations/' + encodeURIComponent(id) + '?' + params, signal),
  meFeatures: (signal?: AbortSignal) => get<{ features: FeatureAccess[] }>('/me/features', signal),
  setMeFeature: (key: string, optedIn: boolean, expectedRevision: number) => send<{ features: FeatureAccess[] }>('PATCH', '/me/features/' + encodeURIComponent(key), { optedIn, expectedRevision }),
  adminFeatures: (signal?: AbortSignal) => get<{ features: FeatureAccess[] }>('/admin/features', signal),
  adminSetFeature: (key: string, lifecycle: FeatureAccess['lifecycle'], expectedRevision: number, reason: string) => send<{ features: FeatureAccess[] }>('PATCH', '/admin/features/' + encodeURIComponent(key), { lifecycle, expectedRevision, reason }),
  me: (signal?: AbortSignal) => get<MeResponse>('/me', signal),
  ping: (signal: AbortSignal) => pingReachable(signal),
  // Account settings (migration 049) — the server-side home of what used to be
  // device-only preferences. PATCH takes any subset and returns the whole row.
  settings: (signal?: AbortSignal) => get<{ settings: UserSettings; defaults?: AppDefaults }>('/me/settings', signal),
  updateSettings: (patch: Partial<UserSettings>) => send<{ settings: UserSettings }>('PATCH', '/me/settings', patch),
  // Profile showcase — the user_showcase table, replacing the old
  // localStorage-only `deckpal.showcase.v1`. PUT replaces the whole set; the
  // server resolves each card id to its primary variant.
  showcase: (signal?: AbortSignal) => get<{ showcase: ShowcaseSlot[] }>('/me/showcase', signal),

  // ── Billing ──────────────────────────────────────────────────────────────
  // `billing()` is the pure read (the profile page). `billingVisit()` is the
  // same body plus a counted session, which is why it is a POST -- a GET with
  // a side effect gets fired by anything that prefetches, and the side effect
  // here decides when somebody is asked for money. Called once per app boot.
  billing: (signal?: AbortSignal) => get<BillingState>('/me/billing', signal),
  billingHistory: (kind: PaymentHistoryKind, cursor?: string, signal?: AbortSignal) => get<PaymentHistoryPage>(`/me/billing/history?kind=${kind}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, signal),
  billingVisit: () => send<BillingState>('POST', '/me/billing/visit'),
  /**
   * Stamp "we asked". `dismissed` distinguishes walking away from answering:
   * both buy the same month of quiet, but only one is a dismissal, and
   * recording both against the same exposure made the experiment's outcomes
   * overlap. `context` carries the `forced-` label under the testing override.
   */
  ackSupportPrompt: (kind: SupportPromptKind, opts: { dismissed: boolean; context?: string }) =>
    send<BillingState>('POST', '/me/billing/prompt-ack', {
      kind,
      dismissed: opts.dismissed,
      ...(opts.context ? { context: opts.context } : {}),
    }),
  /**
   * Replace the card and settle whatever failed. Separate from `setSupport` on
   * purpose: changing a card is not changing an amount, and conflating them
   * un-cancelled pending stops and logged card fixes as conversions.
   * `settled` says whether the outstanding invoice actually went through.
   */
  replacePaymentMethod: (setupIntentId: string) =>
    send<BillingState & { settled: boolean }>('POST', '/me/billing/payment-method', { setupIntentId }),
  /**
   * The ask was displayed. This is the experiment's denominator -- without it
   * there is no conversion rate, only a count of people who said yes. Fired
   * when the modal actually mounts, not when the state is fetched: most loads
   * show no modal at all.
   */
  supportPromptShown: (kind: SupportPromptKind, context: string) =>
    // `kind` as well as `context`: showing the ask is what SETTLES it, so the
    // server needs to know whether this was the onboarding one. See the route.
    send<{ recorded: boolean }>('POST', '/me/billing/prompt-shown', { kind, context }),
  /** A SetupIntent for the Payment Element. The secret reaches the browser by design. */
  billingSetupIntent: () =>
    send<{ clientSecret: string; publishableKey: string; mode: string }>('POST', '/me/billing/setup-intent'),
  /**
   * The one number the client chooses. `setupIntentId` is sent only on the leg
   * where a card was just entered; the server validates it against the customer
   * it resolved from the session before doing anything with it.
   */
  /**
   * `expected` is what the SCREEN was showing when the reader pressed the
   * button, and the server refuses the write with a 409 if the account has
   * moved on. Two tabs are two mounts and share no state: without this, a stale
   * tab's "Continue with $0" scheduled the end of a subscription the other tab
   * had just created and reported that nothing had changed.
   */
  setSupport: (
    amountCents: number,
    setupIntentId?: string,
    context?: string,
    expected?: { cents: number; cancelAtPeriodEnd: boolean },
  ) =>
    send<BillingState>('PUT', '/me/billing/subscription', {
      amountCents,
      ...(setupIntentId ? { setupIntentId } : {}),
      // Where the answer came from, so a $1 rung that works in the welcome flow
      // and fails in the month-later check-in is visible rather than pooled.
      ...(context ? { context } : {}),
      ...(expected ? { expectedCents: expected.cents, expectedCancelAtPeriodEnd: expected.cancelAtPeriodEnd } : {}),
    }),
  /**
   * A one-off contribution, charged to the card on file. `setupIntentId` only
   * on the leg where a card was just entered, exactly as the subscription call.
   * `paid` is false when the issuer wants the reader to confirm — `clientSecret`
   * then carries the challenge.
   */
  giveOnce: (amountCents: number, opts: { setupIntentId?: string; context?: string; attemptId: string }) =>
    // `status` is the PaymentIntent's own, and the reason it is here is that
    // `paid: false` alone cannot be spoken: `processing` means the money may
    // still leave, and telling somebody "nothing has been charged" then invites
    // a second payment.
    send<BillingState & { paid: boolean; status: string | null }>('POST', '/me/billing/one-time', {
      amountCents,
      ...(opts.setupIntentId ? { setupIntentId: opts.setupIntentId } : {}),
      ...(opts.context ? { context: opts.context } : {}),
      // ONE id per user-initiated attempt, held across every retry of it. This
      // is what makes a network retry or a double click a single charge: the
      // server puts it in the Stripe idempotency key. A new id is minted only
      // when the reader deliberately starts again.
      attemptId: opts.attemptId,
    }),
  /**
   * Report a one-off that needed the bank's confirmation.
   *
   * The charge call returns without recording anything when the issuer steps
   * in, because nothing has been paid at that moment. This hands back the
   * intent so the server can read its real status — re-posting the original
   * request would not work, since its idempotency key would replay the
   * original "needs confirmation" answer rather than the settled one.
   */
  confirmOneTime: (paymentIntentId: string, context: string) =>
    send<BillingState & { paid: boolean }>('POST', '/me/billing/one-time/confirm', { paymentIntentId, context }),
  /**
   * Re-read Stripe after an authentication challenge completed in the browser.
   *
   * `context` reports the CONFIRMED outcome: the write that started the
   * challenge deliberately recorded nothing, because at that moment nothing had
   * been paid. Passing it here records the answer exactly once, and only if the
   * subscription really is paying now.
   *
   * `amountCents` is sent for symmetry with that write and is IGNORED by the
   * server, which records `support_cents` as Stripe reports it — the client
   * naming its own amount was the one number an account could have set to
   * anything without going near Stripe.
   */
  refreshBilling: (confirmed?: { amountCents: number; context: string }) =>
    send<BillingState>('POST', '/me/billing/refresh', confirmed ?? {}),
  /** Stripe's hosted portal: invoices, receipts, the long tail of card management. */
  billingPortal: () => send<{ url: string }>('POST', '/me/billing/portal'),
  setShowcase: (cards: (string | null)[]) => send<{ showcase: ShowcaseSlot[] }>('PUT', '/me/showcase', { cards }),

  // Insights / gamification (Phase 6)
  overview: (signal?: AbortSignal) => get<InsightsOverview>('/insights/overview', signal),

  // Personal access tokens (Profile → Agent access). `secret` comes back on
  // create and NOWHERE else — the server stores only a hash of it.
  apiTokens: (signal?: AbortSignal) => get<{ tokens: ApiTokenRow[]; canGrantDeckeImprovementRead: boolean }>('/tokens', signal),
  // `scope` 'read' mints a read-only token (migration 085); the server treats
  // an absent scope as 'full', so it is always sent rather than defaulted here.
  createApiToken: (name: string, scope: 'full' | 'read', deckeImprovementRead = false) =>
    send<{ token: ApiTokenRow; secret: string }>('POST', '/tokens', { name, scope, deckeImprovementRead }),
  revokeApiToken: (id: string) => send<{ token: ApiTokenRow }>('DELETE', `/tokens/${encodeURIComponent(id)}`),

  // OAuth "Connect" flow (/authorize consent screen). See apps/api/src/routes/oauth.ts.
  oauthClient: (clientId: string, redirectUri: string) =>
    get<OAuthClientInfo>(
      `/oauth/client?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    ),
  oauthDecision: (body: {
    decision: 'allow' | 'deny'
    responseType: string
    clientId: string
    redirectUri: string
    codeChallenge: string
    codeChallengeMethod: string
    state?: string
    resource?: string
    scope?: 'full' | 'read'
    deckeImprovementRead?: boolean
  }) => send<{ redirectTo: string }>('POST', '/oauth/authorize/decision', body),

  // Profile photo. The server stores a 256×256 WebP re-encoded from whatever
  // was uploaded, so `avatarUrl` changes on every replace (the object key is
  // random) and never needs a cache-busting query string.
  avatar: (signal?: AbortSignal) => get<AvatarState>('/avatar', signal),
  uploadAvatar: (file: Blob) => upload<AvatarState>('/avatar', file),
  removeAvatar: () => send<AvatarState>('DELETE', '/avatar'),

  submitBug: (body: {
    text: string
    page: string
    screenshot?: string
    viewport?: string
    userAgent?: string
    kind?: 'bug' | 'feature'
  }) =>
    send<{ id: string; saved?: string; issueUrl?: string; issueNumber?: number; note?: string }>('POST', '/bugs', body),
  // See the standalone `reportClientError` above for why this is not `send()`.
  reportClientError,
  cardPriceHistory: (cardId: string, range: ValueRange, currency = 'USD', signal?: AbortSignal) =>
    get<CardPriceHistoryResponse>(
      `/cards/${encodeURIComponent(cardId)}/prices?range=${range}&currency=${encodeURIComponent(currency)}`,
      signal,
    ),

  cardLegality: (cardId: string, signal?: AbortSignal) =>
    get<CardLegalityResponse>(`/cards/${encodeURIComponent(cardId)}/legality`, signal),

  insightsValue: (range: ValueRange, currency = 'USD', signal?: AbortSignal) =>
    get<ValueResponse>(`/insights/value?range=${range}&currency=${encodeURIComponent(currency)}`, signal),
  dex: (params: URLSearchParams, signal?: AbortSignal) =>
    get<SpeciesGridResponse>(`/insights/pokedex?${params.toString()}`, signal),
  /**
   * The species grid's FULL page, following `pagination.pageCount` past
   * whatever `pageSize` the caller requested — mirroring `setAllCards`'
   * shape for `GET /sets/:setId` (PR #205, `pagePlan.ts`'s header comment).
   *
   * `PokedexIndex.tsx` and `Profile.tsx` both request `pageSize: '1025'` to
   * get the whole National Dex in one call, which is complete only because
   * 1025 also happens to be today's species total AND `GET /insights/pokedex`'s
   * own server-side page-size cap (`clampInt(…, 1, 1025)`,
   * `apps/api/src/routes/insights.ts`). The day a new generation adds species
   * #1026+, that single request silently stops being everything — the newest
   * species, the ones a "what's new" view most wants, are exactly what falls
   * off the end. `pagination.total`/`pageCount` are already correct on page 1
   * regardless of species count, so this fetches it, asks `remainingPages`
   * whether there's more, and — only then — fetches the rest in parallel
   * before concatenating `species`. No caller needs to know the current dex
   * size to stay correct.
   */
  dexAll: async (params: URLSearchParams, signal?: AbortSignal): Promise<SpeciesGridResponse> => {
    const first = await api.dex(params, signal)
    const rest = remainingPages(first.pagination)
    if (rest.length === 0) return first
    const pages = await Promise.all(
      rest.map((page) => {
        const p = new URLSearchParams(params)
        p.set('page', String(page))
        return api.dex(p, signal)
      }),
    )
    return { ...first, species: [...first.species, ...pages.flatMap((r) => r.species)] }
  },
  species: (id: string, signal?: AbortSignal) =>
    // `/insights/pokedex/:speciesId` — NOT `/insights/deckpal/…`. The pokedex→
    // deckpal rename swept this string and 404'd every species page ("No such
    // route"); the route is the Pokédex feature, not the product name.
    get<SpeciesDetailResponse>(`/insights/pokedex/${encodeURIComponent(id)}`, signal),

  // UXC-04: a bounded, paged page of the caller's own owned cards — see
  // OwnedCardsResponse above. Params: q (name filter), sort=value|recent,
  // page, pageSize (max 100).
  ownedCards: (params: URLSearchParams, signal?: AbortSignal) =>
    get<OwnedCardsResponse>(`/me/cards?${params.toString()}`, signal),
}
