# Hare revamp 06: SDK parity audit (A12)

Audit of the installed SDK surface against `AgentDefinitionV1` (`packages/definition/src/schema.ts`),
`HareChat` (`apps/hare-agents/src/hare-chat.ts`), and the settings form (`apps/hare-web/src/components/agent-settings.tsx`).

**Pinned versions audited:**
- `agents`: `0.37.1`
- `@cloudflare/think`: `0.26.0`
- `ai`: `7.1.16`
- `@cloudflare/codemode`: `0.5.10`

**Keeping this current:** Re-run this audit on every `agents`, `@cloudflare/think`, or `ai` version bump (alongside re-recording the S0 protocol fixtures in `05-client-protocol.md`). The drift test in `packages/definition/src/definition.test.ts` parses the installed `Think` class declaration and fails if any public member name is missing from the first column of the table below.

**Status legend:**
- `exposed` — definition field exists AND `HareChat` applies it AND a settings control exists in `hare-web`. (If any piece is missing, the status says what is missing.)
- `planned A13` / `planned A14` / `planned A15` / `planned A16` / `<unit>` — targeted by that unit.
- `platform` — hare sets or owns it itself; withheld from the agent definition (never user-editable).
- `excluded` — intentionally not exposed (with a one-line reason).

## SDK option matrix

| SDK option | Definition field | Settings UI | Status |
|---|---|---|---|
| `Think.maxSteps` | `loop.maxSteps` | Chat tab → Steps per turn | exposed |
| `Think.sendReasoning` | `loop.sendReasoning` (proposed) | — | proposed, no unit yet (default true in Think; no field or UI yet) |
| `Think.messageConcurrency` | `loop.messageConcurrency` | Chat tab → Messages sent during a reply | exposed |
| `Think.messengerConcurrency` | — | — | planned C-channels (messenger threads out of M1) |
| `Think.messageMetadata` | — | — | platform (hare stamps turn metadata: org/agent/user/source/scheduleId) |
| `Think.contextOverflow` | `session.overflowGuardTokens` | Chat tab → Overflow guard (tokens) | exposed (`reactive: true` is platform; `proactive.maxInputTokens` is driven by `session.overflowGuardTokens`, `0` disables) |
| `Think.tracing` | — | — | platform (hare owns OTel/Workers tracing config) |
| `Think.storeMessages` | — | — | platform (tracing payload policy, tenant privacy default) |
| `Think.storeTools` | — | — | platform (tracing payload policy, tenant privacy default) |
| `Think.harness` | — | — | platform (internal Think runtime handle) |
| `Think.session` | `session.*` | Chat tab → Compaction | exposed (`compactAfterTokens`, `keepRecentTokens`, `trigger`, `overflowGuardTokens` via `configureSession` / `#applyRuntimeSettings`) |
| `Think.workspace` | `tools.workspace` | Tools tab → Workspace | exposed (toggles workspace tools in `#turnTools`; DO storage backend is platform) |
| `Think.includeMcpTools` | — | — | platform (always true; per-server tools flow through `#turnTools` and tool search) |
| `Think.waitForMcpConnections` | `mcp.connectTimeoutMs` | — | partial: field exists & `HareChat` applies it, **no Settings UI control** |
| `Think.extensionLoader` | — | — | platform (withheld in `WITHHELD_KEYS`; C-code `LimitedLoader` wraps `env.LOADER`) |
| `Think.extensionManager` | — | — | platform (internal Think manager created when `extensionLoader` is set) |
| `Think.hookTimeout` | — | — | platform (withheld in `WITHHELD_KEYS`; fixed safety bound for extension hooks) |
| `Think.fetchTools` | `tools.webFetch` | Tools tab → Web fetch | exposed (hare uses `webFetchTool` from `agents/webfetch/ai-sdk` instead of Think's workspace-coupled `fetchTools`) |
| `Think.hydrationByteBudget` | — | — | platform (withheld in `WITHHELD_KEYS`; memory safety bound) |
| `Think.mediaEviction` | `session.mediaEviction` (proposed) | — | planned A15 (evict aged media to workspace) |
| `Think.truncationStep` | — | — | platform (internal media-eviction batching knob) |
| `Think.renderAttachment` | — | — | platform (internal channel attachment renderer) |
| `Think.CHAT_FIBER_NAME` | — | — | platform (internal Think static constant) |
| `Think.getOnStartDegradations` | — | — | platform (internal health inspection) |
| `Think.getModel` | `model.id` | Model tab → Chat model | exposed |
| `Think.getAIBinding` | — | — | platform (withheld in `WITHHELD_KEYS`; returns `env.AI`) |
| `Think.getGateway` | — | — | platform (withheld in `WITHHELD_KEYS`; always named `env.AI_GATEWAY_ID` + tenant metadata) |
| `Think.resolveModel` | — | — | platform (internal Think model resolution helper) |
| `Think.getSystemPrompt` | `instructions` | Chat tab → Standing instructions | exposed (served via `role` context block in `configureContext`) |
| `Think.getTools` | `tools.*` | Tools tab | exposed (returns tool-search tools + `search_history`; per-turn gating in `#turnTools`) |
| `Think.configureSession` | `session.compactAfterTokens`, `session.keepRecentTokens`, `session.trigger` | Chat tab → Compaction | exposed (compaction summarizes with `model.fallbackId`) |
| `Think.configure` | — | — | excluded (hare stores config in D1 `agent_versions`, not per-DO `configure()`) |
| `Think.getConfig` | — | — | excluded (hare reads active definition version from D1) |
| `Think.getSkills` | `skills` (proposed) | — | planned C-code (skills out of M1) |
| `Think.getSkillScriptRunner` | — | — | planned C-code (sandboxed skill runner out of M1) |
| `Think.configureContext` | `instructions`, `memory.enabled`, `memory.maxTokens`, `blocks` | Chat tab → Instructions/Memory (no UI for `blocks`) | partial: `instructions`, `memory.*` exposed; **`blocks` has field & runtime support but no Settings UI control** |
| `Think.getExtensions` | `extension` (proposed) | — | planned C-code (sandboxed Dynamic Worker extensions out of M1) |
| `Think.getActions` | — | — | planned A14 / C-workflows (action framework not wired in M1) |
| `Think.authorizeTurn` | — | — | platform (hare authorizes via org/member JWT + ledger spend gate) |
| `Think.authorizeAction` | `tools.approvals.*` (proposed) | — | planned A14 (approval policy enforcement) |
| `Think.actionLedgerRetention` | — | — | platform (retention policy for action idempotency ledger) |
| `Think.actionPendingApprovalTtlMs` | — | — | planned A14 (platform default TTL for paused approvals) |
| `Think.actionLedgerPendingRetryLeaseMs` | — | — | platform (internal lease timing for keyed actions) |
| `Think.replyAttachments` | — | — | excluded (no channel attachment producers in M1) |
| `Think.pendingApprovals` | — | — | planned A14 (RPC/UI surface for pending approvals) |
| `Think.describePausedExecution` | — | — | planned A14 (human-readable approval card metadata) |
| `Think.codemode` | — | — | planned C-code (Dynamic Worker code execution out of M1) |
| `Think.pendingExecutions` | — | — | planned A14 / C-code (paused codemode executions) |
| `Think.approveExecution` | — | — | planned A14 (approval resolution callable) |
| `Think.rejectExecution` | — | — | planned A14 (rejection resolution callable) |
| `Think.getMessengers` | — | — | planned C-channels (Slack/Telegram out of M1) |
| `Think.bindActiveDeliverySurface` | — | — | planned C-channels (messenger delivery helper) |
| `Think.deliverNotice` | — | — | platform (hare emits notices via `data-hare-notice` / turn errors) |
| `Think.configureChannels` | `voice.turnInstructions` | Voice tab → Voice instructions | exposed (voice channel instructions wired; non-voice messengers planned C-channels) |
| `Think.getScheduledTasks` | `schedules` (proposed) | — | planned C-task (code-declared schedules; user reminders use `tools.reminders` + `this.schedule`) |
| `Think.getDefaultTimezone` | `timezone` | Model tab → Time zone | partial: field exists & used for daily cap + `list_reminders`, **not wired to `Think.getDefaultTimezone` override** |
| `Think.internal_reconcileScheduledTasks` | — | — | platform (internal Think schedule reconciliation) |
| `Think.beforeTurn` | `model.*`, `loop.maxSteps`, `tools.*`, `mcp.*`, `limits.dailyCapUsd` | Model / Chat / Tools / MCP tabs | exposed (loads definition, runs spend gate, reconciles MCP, builds `#turnTools`, attaches step gate) |
| `Think.beforeToolCall` | `tools.approvals.*` (proposed) | — | planned A14 (approval gating & per-turn tool-call budget) |
| `Think.afterToolCall` | — | — | platform (internal/future telemetry hook) |
| `Think.beforeStep` | — | — | platform (available for future per-step preparation; step gate currently uses `stopWhen`) |
| `Think.onStepEnd` | — | — | platform (charges ledger `tokens` meter, records `answered_by` / `fallback`, triggers compaction) |
| `Think.onStepFinish` | — | — | excluded (deprecated in Think; use `onStepEnd`) |
| `Think.onChunk` | — | — | platform (internal streaming hook) |
| `Think.onChatResponse` | — | — | platform (finalizes `hare_turns`, cleans billing maps, runs `#compactIfDue`) |
| `Think.onChatError` | — | — | platform (error shaping) |
| `Think.classifyChatError` | — | — | platform (`defaultContextOverflowClassifier`; A5/A9 budget-429 fatal classification lives here) |
| `Think.messages` | — | — | platform (runtime message view getter) |
| `Think.activeChannel` | — | — | platform (runtime channel getter) |
| `Think.activeTurnMetadata` | — | — | platform (runtime turn metadata getter) |
| `Think.activeTurn` | — | — | platform (runtime active turn getter) |
| `Think.sessions` | — | — | platform (runtime durable Sessions handle) |
| `Think.streams` | — | — | platform (runtime durable chunk log handle) |
| `Think.getMessages` | — | — | platform (runtime read; clients use `cf_agent_chat_messages` / `getHistoryPage`) |
| `Think.saveMessages` | — | — | platform (runtime write; clients use `cf_agent_use_chat_request`) |
| `Think.clearMessages` | — | — | platform (runtime destructive op; not exposed as definition field) |
| `Think.addMessages` | — | — | platform (runtime write helper) |
| `Think.getMessengerContext` | — | — | planned C-channels (messenger threads out of M1) |
| `Think.chatWithMessengerContext` | — | — | planned C-channels (messenger threads out of M1) |
| `Think.runTurn` | — | — | platform (used internally by `onTurn` voice and `runReminder`) |
| `Think.submitMessages` | — | — | platform (runtime submission API) |
| `Think.inspectSubmission` | — | — | platform (used internally by `cancelQueued`) |
| `Think.listSubmissions` | — | — | platform (runtime submission inspection) |
| `Think.deleteSubmission` | — | — | platform (runtime submission management) |
| `Think.deleteSubmissions` | — | — | platform (runtime submission management) |
| `Think.waitForSubmission` | — | — | platform (runtime submission helper) |
| `Think.chat` | — | — | platform (runtime chat entry point) |
| `Think.cancelSubmission` | — | — | platform (runtime cancellation API) |
| `Think.cancelChat` | — | — | platform (called by `stopReply` and `cancelQueued` callables) |
| `Think.cancelAllChats` | — | — | platform (runtime cancellation API) |
| `Think.chatRecovery` | — | — | platform (withheld in `WITHHELD_KEYS`; hardcoded `true` in `HareChat`) |
| `Think.chatStreamStallTimeoutMs` | `loop.stallTimeoutMs` | Chat tab → Stall timeout (seconds) | exposed |
| `Think.reportProgress` | — | — | planned A13 (sub-agent progress frames) |
| `Think.startAgentToolRun` | — | — | planned A13 (sub-agent invocation host method) |
| `Think.cancelAgentToolRun` | — | — | planned A13 (sub-agent cancellation host method) |
| `Think.inspectAgentToolRun` | — | — | planned A13 (sub-agent inspection host method) |
| `Think.getAgentToolChunks` | — | — | planned A13 (sub-agent chunk replay host method) |
| `Think.tailAgentToolRun` | — | — | planned A13 (sub-agent live tail host method) |
| `TurnConfig.model` | `model.id` | Model tab → Chat model | exposed (passed in `beforeTurn`) |
| `TurnConfig.instructions` | `instructions` | Chat tab → Standing instructions | exposed (workspace capability line stripped in `#turnTools` when `tools.workspace` is off) |
| `TurnConfig.system` | — | — | excluded (deprecated in Think; use `instructions`) |
| `TurnConfig.messages` | — | — | platform (assembled by Think session) |
| `TurnConfig.tools` | `tools.*` | Tools tab | exposed (capped at `tools.maxResultChars` in `#turnTools`) |
| `TurnConfig.activeTools` | `tools.*` | Tools tab | exposed (filtered by enabled switches and `tools.toolSearch`) |
| `TurnConfig.toolChoice` | — | — | excluded (no per-agent override needed; model chooses tools) |
| `TurnConfig.maxSteps` | `loop.maxSteps` | Chat tab → Steps per turn | exposed (passed in `beforeTurn`) |
| `TurnConfig.stopWhen` | — | — | platform (ledger `stepGate` attached in `beforeTurn`) |
| `TurnConfig.sendReasoning` | `loop.sendReasoning` (proposed) | — | proposed, no unit yet (per-turn override mirroring `Think.sendReasoning`) |
| `TurnConfig.messageMetadata` | — | — | platform (hare owns assistant message metadata) |
| `TurnConfig.chatStreamStallTimeoutMs` | `loop.stallTimeoutMs` | Chat tab → Stall timeout (seconds) | exposed (set at instance level; per-turn override unused) |
| `TurnConfig.maxOutputTokens` | `model.maxOutputTokens` (proposed) | — | proposed, no unit yet (output token ceiling, clamped to platform max) |
| `TurnConfig.temperature` | `model.temperature` (proposed) | — | proposed, no unit yet (optional sampling temperature 0–2) |
| `TurnConfig.topP` | `model.topP` (proposed) | — | proposed, no unit yet (optional nucleus sampling) |
| `TurnConfig.topK` | — | — | excluded (rarely needed; add only on demand) |
| `TurnConfig.presencePenalty` | — | — | excluded (rarely needed; not supported uniformly across providers) |
| `TurnConfig.frequencyPenalty` | — | — | excluded (rarely needed; not supported uniformly across providers) |
| `TurnConfig.stopSequences` | — | — | excluded (rarely needed for chat agents) |
| `TurnConfig.seed` | — | — | excluded (rarely needed; not supported uniformly across providers) |
| `TurnConfig.maxRetries` | — | — | platform (retry policy owned by hare + `createAI` fallback) |
| `TurnConfig.timeout` | `model.requestTimeoutMs` | Model tab → Request timeout (seconds) | exposed (applied via `createAI` gateway `requestTimeoutMs`) |
| `TurnConfig.headers` | — | — | platform (auth/gateway headers owned by hare; never user-editable) |
| `TurnConfig.providerOptions` | `model.reasoningEffort`, `model.sessionAffinity` | Model tab → Reasoning effort, Session affinity | exposed (applied via `createAI` `ModelOptions` rather than raw `providerOptions`) |
| `TurnConfig.telemetry` | — | — | platform (OTel tracing config owned by hare) |
| `TurnConfig.experimental_telemetry` | — | — | excluded (deprecated alias of `telemetry`) |
| `TurnConfig.experimental_transform` | — | — | excluded (internal stream transformation hook) |
| `TurnConfig.repairToolCall` | — | — | excluded (internal repair hook; functions cannot be serialized in definitions) |
| `TurnConfig.output` | — | — | excluded (structured output is for task/workflow agents, not chat host) |
| `AgentStaticOptions.sendIdentityOnConnect` | — | — | platform (clients rely on `cf_agent_identity` frame; see `05-client-protocol.md`) |
| `AgentStaticOptions.hungScheduleTimeoutSeconds` | — | — | platform (DO scheduler safety bound) |
| `AgentStaticOptions.keepAliveIntervalMs` | — | — | platform (DO alarm heartbeat cadence) |
| `AgentStaticOptions.retry` | — | — | platform (default retry options for `schedule()` / `queue()`) |
| `AgentStaticOptions.fiberRecoveryHookTimeoutMs` | — | — | platform (internal fiber recovery timeout) |
| `AgentStaticOptions.fiberRecoveryScanDeadlineMs` | — | — | platform (internal fiber recovery scan deadline) |
| `AgentStaticOptions.fiberRecoveryMaxAgeMs` | — | — | platform (internal poison-row expiry) |
| `AgentStaticOptions.agentToolReattachNoProgressTimeoutMs` | `subAgents.noProgressTimeoutMs` (proposed) | — | planned A13 (parent wait timeout with no child progress) |
| `AgentStaticOptions.agentToolReattachMaxWindowMs` | `subAgents.maxWindowMs` (proposed) | — | planned A13 (hard wall-clock ceiling on sub-agent re-attach) |
| `AgentStaticOptions.detachedMaxBudgetMs` | `subAgents.detached.maxBudgetMs` (proposed) | — | planned A13 (absolute safety ceiling for detached runs) |
| `AgentStaticOptions.detachedNoProgressBudgetMs` | `subAgents.detached.noProgressBudgetMs` (proposed) | — | planned A13 (resetting no-progress window for detached runs) |
| `AgentStaticOptions.maxAlarmMemoryLimitStrikes` | — | — | platform (OOM circuit breaker for DO alarm retries) |
| `Agent.schedule` | `tools.reminders` | Tools tab → Reminders | exposed (exposed as `schedule_reminder`/`list_reminders`/`cancel_reminder` with 10-reminder / 5-min limit) |
| `Agent.queue` | — | — | platform (internal durable work queue; event intake planned A10) |
| `addMcpServer options.id` | `mcp.servers[].name` | MCP tab | exposed (uses server `name` as stable id) |
| `addMcpServer options.callbackHost` | — | — | platform (always `env.HARE_WEB_ORIGIN`) |
| `addMcpServer options.callbackPath` | — | — | platform (uses default `/agents/{class}/{name}/callback` routed through hare-web) |
| `addMcpServer options.agentsPrefix` | — | — | platform (default `"agents"`) |
| `addMcpServer options.client` | — | — | platform (hare client metadata for MCP handshake) |
| `addMcpServer options.transport.headers` | `mcp.servers[].auth` (proposed) | — | planned A11 / M3 (static header secrets via credential vault; never plaintext in definition) |
| `addMcpServer options.transport.type` | `mcp.servers[].transport` (proposed) | — | planned A11 (`"auto" \| "sse" \| "streamable-http"`, currently SDK default `"auto"`) |
| `addMcpServer options.transport.skipIssuerMetadataValidation` | — | — | excluded (security-weakening escape hatch; never exposed to tenants) |
| `addMcpServer options.retry` | — | — | platform (connection retry policy owned by hare) |
| `agentTool` | `subAgents.agents[]` (proposed) | — | planned A13 (delegate to another org agent by `agentId`) |
| `RunAgentToolOptions.detached` | `subAgents.agents[].detached` (proposed) | — | planned A13 (run sub-agent detached in background) |
| `RunAgentToolOptions.eventDelivery` | — | — | planned A13 (`"full" \| "terminal"`, platform-chosen by host/UI) |
| `DetachedAgentToolConfig.onFinish` | — | — | planned A13 (platform method name `_cfDetachedNotifyFinish` via `notify`) |
| `DetachedAgentToolConfig.maxBudgetMs` | `subAgents.detached.maxBudgetMs` (proposed) | — | planned A13 (per-run override of absolute safety ceiling) |
| `DetachedAgentToolConfig.noProgressBudgetMs` | `subAgents.detached.noProgressBudgetMs` (proposed) | — | planned A13 (per-run override of resetting no-progress window) |
| `DetachedAgentToolConfig.notify` | `subAgents.agents[].notify` (proposed) | — | planned A13 (inject completion turn back into chat when detached run ends) |
| `DetachedAgentToolConfig.onMilestones` | `subAgents.agents[].milestones` (proposed) | — | planned A13 (`"narrate" \| "react"` milestone surfacing) |
| `withVoice` (`VoiceAgentOptions.historyLimit`) | — | — | excluded (Think's session is the only history; voice stores nothing) |
| `withVoice` (`VoiceAgentOptions.audioFormat`) | — | — | platform (audio wire format fixed for web + SwiftUI clients) |
| `withVoice` (`VoiceAgentOptions.sampleRate`) | — | — | platform (matches STT/TTS pipeline and SwiftUI resampler) |
| `withVoice` (`VoiceAgentOptions.maxMessageCount`) | — | — | excluded (Think's session is the only history) |
| `withVoice` (`VoiceAgentOptions.diagnostics`) | — | — | platform (unstable diagnostic event stream, internal only) |
| `withVoiceInput` (`VoiceInputOptions`) | — | — | excluded (hare uses full duplex `withVoice`, not STT-only mixin) |
| `WorkersAITTSOptions.model` / `speaker` | `voice.tts.model`, `voice.tts.speaker` | Voice tab → Text to speech, Speaker | exposed |
| `WorkersAIFluxSTTOptions` / `WorkersAINova3STTOptions` | `voice.stt.model`, `voice.keyterms` | Voice tab → Speech to text (no UI for `keyterms`) | partial: `voice.stt.model` exposed; **`voice.keyterms` has field & runtime support but no Settings UI control** |
| `createAI` (`settings.binding` / `accountId` / `apiToken`) | — | — | platform (withheld in `WITHHELD_KEYS`; always `env.AI` binding) |
| `createAI` (`settings.gateway`) | — | — | platform (withheld in `WITHHELD_KEYS`; always `env.AI_GATEWAY_ID` + tenant metadata) |
| `ModelOptions.fallback` | `model.fallbackId` | Model tab → Fallback model | exposed (single fallback leg in `AgentDefinitionV1`; multi-leg array proposed, no unit yet) |
| `ModelOptions.headers` | — | — | platform (gateway/auth headers owned by hare) |
| `ModelOptions.sessionAffinity` | `model.sessionAffinity` | Model tab → Session affinity | exposed (sends `x-session-affinity` for prefix-cache reuse) |
| `ModelOptions.reasoningEffort` | `model.reasoningEffort` | Model tab → Reasoning effort | exposed (`provider-default` sends nothing; effective value shown from catalog) |
| `ModelOptions.chatTemplateKwargs` | — | — | excluded (raw model-specific kwargs; covered by `reasoningEffort`) |
| `webSearchTool` (`options.gateway`) | — | — | platform (always `env.AI_GATEWAY_ID`) |
| `webSearchTool` (`options.provider`) | — | — | platform (platform-chosen default provider, e.g. `ceramic`) |
| `webSearchTool` (`options.byokAlias`) | — | — | excluded (A9 uses per-request keys, never account-wide `byokAlias`) |
| `webFetchTool` | `tools.webFetch` | Tools tab → Web fetch | exposed (default limits; allowlist `tools.fetch.allow` planned if needed) |
| `codemode` (`@cloudflare/codemode`) | `tools.codeExecution` (proposed) | — | planned C-code (Dynamic Worker code execution out of M1) |
| `AgentWorkflow` (`agents/workflows`) | `workflows` (proposed) | — | planned C-workflows (long-running approval workflows out of M1) |
| `browserTool` (`BrowserToolOptions`) | `tools.browser` (proposed) | — | planned C-browser (Browser Rendering + Dynamic Worker out of M1) |
| `ai` `tool.needsApproval` | `tools.approval.*`, `mcp.servers[].approval` | Tools tab → Off / Ask / Always per group; MCP tab → Auto / Always / Ask / Never per server | exposed (A14; `call_tool` asks when its target would) |

## Proposed definition fields for A13 and A14

These names are concrete starting points for the next two units so schema, runtime, and settings UI stay aligned.

### A13 — Sub-agents (delegation by org agent id)

```ts
subAgents: z
  .strictObject({
    /** Org agents this agent may delegate to, referenced by agent id. */
    agents: z
      .array(
        z.strictObject({
          agentId: z.string(),
          /** Run in background without blocking the parent turn. */
          detached: z.boolean().default(false),
          /** For detached runs, inject a completion turn back into this chat. */
          notify: z.boolean().default(true),
          /** Optional milestone forwarding mode for detached runs. */
          milestones: z
            .strictObject({
              names: z.array(z.string().min(1).max(64)).max(10),
              mode: z.enum(['narrate', 'react']).default('narrate'),
            })
            .optional(),
        }),
      )
      .max(5)
      .default([]),
    /** Max concurrent sub-agent runs allowed from this parent thread. */
    maxConcurrent: z.number().int().min(1).max(5).default(2),
    /** Parent re-attach no-progress timeout (ms) for attached runs. */
    noProgressTimeoutMs: z.number().int().min(10_000).max(600_000).default(120_000),
    /** Optional hard wall-clock ceiling (ms) for attached re-attach. */
    maxWindowMs: z.number().int().min(30_000).max(3_600_000).optional(),
    /** Budgets for detached (background) runs. */
    detached: z
      .strictObject({
        /** Absolute safety ceiling (ms). */
        maxBudgetMs: z.number().int().min(60_000).max(86_400_000).default(86_400_000),
        /** Resetting no-progress window (ms); 0 disables (rely on maxBudgetMs). */
        noProgressBudgetMs: z.number().int().min(0).max(86_400_000).default(3_600_000),
      })
      .prefault({}),
  })
  .prefault({})
```

### A14 — Tool approvals (AI SDK `needsApproval`)

```ts
// Inside `tools`: one mode per built-in tool group. "Off" stays the existing boolean toggle
// (webSearch, webFetch, reminders, historySearch, workspace); the settings UI shows one
// Off / Ask / Always control per group.
approval: z
  .strictObject({
    webSearch: z.enum(['always', 'ask']).default('always'),
    webFetch: z.enum(['always', 'ask']).default('always'),
    reminders: z.enum(['always', 'ask']).default('always'),
    historySearch: z.enum(['always', 'ask']).default('always'),
    workspace: z.enum(['always', 'ask']).default('ask'),
  })
  .prefault({})

// On each `mcp.servers[]` entry:
approval: z.enum(['auto', 'always', 'ask', 'never']).default('auto')
```

- `always` runs without asking; `ask` sets `needsApproval` so the turn pauses with an approval card;
  `never` (MCP) offers none of the server's tools.
- `auto` asks unless the tool's MCP annotations say `readOnlyHint: true` or `destructiveHint: false`
  (MCP presumes an unannotated tool destructive).
- Tool search's `call_tool` asks whenever its target would, so a catalog tool cannot skip approval.

## Tern lessons

Tracked from `docs/revamp/03-m1-plan.md` §"Lessons from Tern" (L1–L9).

| # | Lesson | Where it lives now | Status |
|---|---|---|---|
| L1 | Truthful settings / effective reasoning effort (never show "no reasoning" when provider default applies) | `packages/definition/src/effort.ts` (`effectiveEffort`), `apps/hare-agents/src/hare-chat.ts` (`getSettings`, `languageModel`), `apps/hare-web/src/components/agent-settings.tsx` (`EffortField`) | done (Workers AI); gateway ids arrive with A9 |
| L2 | Reasoning effort proven to reach provider through `createAI` for string ids | `apps/hare-agents/src/hare-chat.ts` (`languageModel` → `ModelOptions.reasoningEffort`), tested in `apps/hare-agents/test/chat.test.ts` | done (Workers AI); gateway prefixes (`google/*`, `anthropic/*`, `openai/*`) in A9 |
| L3 | No "unknown" spend; unpriced models either excluded or settled from gateway cost | `apps/hare-agents/src/hare-chat.ts` (`#charge`, `#billingFor`), `@hare/data` (`offeredModels`) | done for Workers AI (unpriced models excluded); gateway-reported settlement in A9 |
| L4 | Request timeout + automatic model fallback via `createAI` `fallback`; record answering model | `model.requestTimeoutMs`, `model.fallbackId` in `schema.ts`, applied in `languageModel()`, recorded in `hare_turns.answered_by`/`fallback` and `ledger_entries` | exposed |
| L5 | Live catalogs with prices for chat models, TTS model/speakers, STT model, effort, compaction thresholds, message concurrency | `@hare/data` `model_catalog`, `apps/hare-web/src/components/agent-settings.tsx` (`ModelPicker`, `VoiceModelField`, `SelectField`) | done (Workers AI); gateway catalog + gateway TTS in A9 |
| L6 | Queued sends while a reply runs, show queued messages with cancel, concurrency as a definition setting | `loop.messageConcurrency` in `schema.ts`, `Think.messageConcurrency` in `hare-chat.ts`, `cancelQueued` callable, `apps/hare-web/src/components/chat.tsx` | exposed |
| L7 | Stock shadcn components and blocks at defaults for non-AI-Elements UI | `apps/hare-web/src/components/ui/*`, `agent-settings.tsx`, `settings-fields.tsx` | done |
| L8 | Basic chat UX in scope (stop, retry, edit/resend, copy, error states, draft persistence, mobile layout) | `apps/hare-web/src/components/chat.tsx` | done (W2) |
| L9 | Unified Billing amounts in cents; avoid `default` BYOK alias; label units and paying credential | `@hare/kit` integer micro-USD helpers, `@hare/data` `ledger_entries.credential` | planned W4 / P1 / A9 |
