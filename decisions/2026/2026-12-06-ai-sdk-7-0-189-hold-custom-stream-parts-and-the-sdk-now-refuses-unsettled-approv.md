---
date: "2026-12-06"
title: "AI SDK 7.0.189: hold custom stream parts, and the SDK now refuses unsettled approvals"
decided_by: "@cheyras (dependency upgrade request; drafted by Claude Opus 5.5 on behalf of @cheyras)"
areas: ["deck-e", "dependencies"]
supersedes: []
---
## 2026-12-06 — AI SDK 7.0.189: hold custom stream parts, and the SDK now refuses unsettled approvals
**Decided by:** @cheyras, who asked for the upgrade. Drafted by Claude Opus 5.5 on behalf of @cheyras.

**Decision:** Upgrade `ai` 7.0.113 → 7.0.189, `@ai-sdk/gateway` 4.0.91 → 4.0.163 and `@ai-sdk/anthropic` 4.0.63 → 4.0.115. Two SDK changes needed changes on our side:

1. `@ai-sdk/anthropic` now emits a `custom` stream part (kind `anthropic.message_start`, changeset `b5dfea1`) right after `response-metadata` on every stream. The direct-to-Anthropic road in `aiRoute.ts` holds parts until the first OUTPUT part, so that an in-stream billing error before any output can still fall back to the Gateway. It counted `custom` as output, so every direct stream committed at its first event and an early in-stream billing error reached the reader instead of falling back. `custom` is now held with the other preamble parts: a LanguageModelV4 `custom` part is a kind plus `providerMetadata`, with no content the reader sees.
2. `ai` 7.0.138 (`7d0458b`) removed the exemption for approved tool calls from its missing-result check. A later leg whose wire still holds an approved call with no result is now refused with `MissingToolResultsError` before the provider is called, where before it was sent and the provider got a `tool_use` with no `tool_result`. Deck-E already avoids that wire on both sides (the browser's `settleApprovedCalls`, the server's `followUpMessages`), so no app change was needed; two tests' premise assertions, which pinned the old SDK behaviour of the counter-case, now pin the new one.

**Why:** The fallback is only safe before output; the fix keeps that rule and keeps every existing fallback and no-splice test passing. The approval change is the SDK closing the hole our own code already worked around, so the shipped behaviour — the approved write's result reaches every later leg, and the write runs once — is unchanged and still asserted.

**Implications:** If a future provider emits a `custom` part that does carry reader-visible content, `PREAMBLE` in `aiRoute.ts` must be revisited. A stale browser that still sends an unsettled approval now fails earlier, in the SDK, rather than at Anthropic; it failed either way. `finishReason` can now be `interrupted` (anthropic changeset for partial streams); nothing in Deck-E switches exhaustively on it, and `needsContinuation` only reacts to `length`.
