# Performance Architecture & Conventions

This guide documents the performance patterns and guardrails used across `hare` (`packages/data`, `packages/core`, `apps/web`, `apps/apple`, and CI).

## 1. D1 & Drizzle (`packages/data`, `packages/core`)

- **Coalesce catalog reads into a single scan.** Use `offeredModelsByKind(db)` (`packages/data/src/catalog.ts`) instead of issuing three separate `offeredModels(db, kind)` queries for `chat`, `tts`, and `stt`.
- **Key in-flight deduplication on the underlying D1 client.** `ensureFreshCatalog` keys `inflightRefreshes` by `(db as { $client?: object }).$client ?? db` (`refreshCacheKey`) so concurrent requests creating separate Drizzle wrapper instances on the same D1 binding coalesce to a single catalog fetch.
- **Prefer single-join authorization checks.** Operations like `createConnectTokenOp` (`packages/core/src/session.ts`) join `agents` with `member` in one query rather than running two sequential round-trips.
- **Cache parsed/resolved documents per object reference.** `openApiIndexOf(spec)` (`packages/core/src/openapi-search-index.ts`) resolves `$ref` pointers and precomputes lowercased search haystacks once per OpenAPI document object in a `WeakMap`, so repeated `searchOpenApiDocument` calls only score text.

## 2. Web (`apps/web`)

- **Share 1-second timers via `useSyncExternalStore`.** Components that display live elapsed durations (`BackgroundRunRow` in `apps/web/src/components/chat/chat-run-rows.tsx`, `useCallElapsed` in `apps/web/src/components/voice-call-controls.tsx`) subscribe to `subscribeSecondTicker` / `getSecondTickerSnapshot` (`apps/web/src/lib/tool-call-summary.ts`) so $N$ concurrent timers share one `setInterval`.
- **Clean up transient UI timers.** Clipboard copy feedback uses `useCopyFeedback` (`apps/web/src/lib/use-copy-feedback.ts`), which clears prior timers on rapid re-clicks and on component unmount.
- **Single-pass message/activity summarization.** `summarizeActivityEntries` (`apps/web/src/lib/tool-call-summary.ts`) computes reasoning/tool counts, status badges, and unique tool preview names in one loop.
- **O(1) lookups & hover prefetching.** List views (`apps/web/src/components/agents-page.tsx`, `apps/web/src/components/agent-skills.tsx`) prebuild `Map` lookups with `useMemo` and prefetch detail/tab queries on `onMouseEnter` / `onFocus`.
- **Client bundle budget.** CI enforces `bun run check:client-bundle` after `apps/web` builds to prevent accidental server-only or oversized imports in client chunks.

## 3. Apple (`apps/apple`)

- **Conform list and table rows to `Equatable` + `.equatable()`.** Row views inside `ForEach` (`AgentRow`, `ActivityRow`, `LiveRunRow`, `RecentRunRow`, `ToolRow`, `TokensChart`, `SkillRow`, `MemberRow`, `InviteRow`, `ConnectedOAuthAppRow`, `McpCatalogRow`, `WorkflowOptionRow`, `WorkflowRunSummaryRow`, `ProviderKeyRow`, `LedgerEntryRow`) implement `nonisolated static func ==` so SwiftUI skips redundant body evaluations when unrelated state changes.
- **Use `Set` for membership checks.** Views like `ActivitySections` (`knownAgentIDs: Set<Agent.ID>`) and `HareSettingsCatalog` (`pageIDs: Set<String>`) precompute sets instead of scanning arrays per row.
- **Respect `accessibilityReduceMotion`.** Animated transitions (`AgentsList`, `HomeView`, `LiveRunRow`, `DisclosureView`) gate animations and `.symbolEffect(.pulse)` on `@Environment(\.accessibilityReduceMotion)`.

## 4. CI (`ci.yml`)

- **Change detection (`changes` job).** E2E and Apple jobs run conditionally based on changed paths (`apps/web/*`, `packages/*`, `apps/apple/*`), while `lint` avoids duplicate linter invocations.
