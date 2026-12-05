---
date: "2026-12-05"
title: "A request body the parser cannot read is a 4xx in JSON, on the API and on /mcp"
decided_by: "Claude Opus 5.5 on behalf of @cheyras (hardening pass, platform area)"
areas: ["api", "mcp", "security"]
supersedes: []
---
## 2026-12-05 — A request body the parser cannot read is a 4xx in JSON, on the API and on /mcp
**Decided by:** Claude Opus 5.5 on behalf of @cheyras (hardening pass, platform area)

**Decision:** Two defects with one cause: `express.json()` refuses a body before
any route runs, and only the oversize refusal (413) had been translated.

1. **REST API** (`errorMiddleware`, `apps/api/src/http.ts`). A body that is not
   valid JSON answered `500 Internal server error` and was logged as
   `[deckpal-api] unhandled`. It is now `400 bad_request` ("Request body is not
   valid JSON."). An aborted body and a Content-Length mismatch are 400 too; an
   unsupported charset or Content-Encoding is `415 unsupported_media_type`.
   Keyed on body-parser's own `type` tags, not a bare `status`, so an unrelated
   error carrying a status cannot choose its own response.
2. **Hosted MCP endpoint** (`createCloudApp`, `apps/mcp/src/cloud.ts`). It had no
   error middleware at all, so express's fallback answered: an HTML page that,
   outside production, prints the stack with file paths, to a caller who has not
   authenticated. A body that is not JSON now gets `400` with the JSON-RPC parse
   error (`-32700`, `id: null`); a body over 1 MB gets
   `413 {error:{code:"payload_too_large"}}`.

Neither forwards the parser's message, which quotes the offending input.

**Why:** A script author with a typo in their JSON was told the server was
broken, and every such typo wrote an "unhandled" line to the function logs, which
is the line someone reads when looking for real faults. On `/mcp` the answer was
not even JSON, so an MCP client could not show anything useful.

**Implications:** A malformed body on `/mcp` is answered before the token is
checked (the parser runs first), so it is 400 rather than 401 even with no
credential. It reveals nothing and costs no database work. Tests:
`apps/api/src/__tests__/bodyLimits.test.ts` and
`apps/mcp/src/__tests__/cloud.test.ts`. `SECURITY.md` (Body-size limits),
`API.md` and `apps/mcp/SPEC.md` say the same.
