# Settings truth audit

Unit: `settings-truth-audit`. Audited on 2026-09-01 against `main`.

The settings surfaces are:

- `apps/hare-web/src/components/agent-settings.tsx` — the web settings form (hand-built controls).
- `packages/definition/src/settings-spec.ts` — the server-built json-render spec every native client renders
  (J1), laid out by `packages/definition/src/settings-layout.ts`.
- The enforcement lives in `apps/hare-agents/src/hare-chat.ts` (the turn), `packages/data/src/ledger.ts` (spend
  gates), `packages/kit/src/compaction.ts` (compaction) and `packages/definition/src/{effort,sampling,approval}.ts`
  (effective values).

Three rules were checked:

1. **Effective**: every setting a surface shows states the value that is actually sent, not the value that was
   asked for.
2. **Enforced**: no surface shows a setting the runtime does not apply, and no setting the runtime applies is
   presented as if it were in effect.
3. **Catalogued**: no model or voice id is written down outside `packages/kit/src/catalog.ts`.

## Verdict table

"Shown value" is what a user reads today (after this PR's fixes). "Enforced where" is the code that applies it.

| Setting | Shown value | Enforced where | Verdict |
| --- | --- | --- | --- |
| `model.id` | Catalog picker with live prices; a saved id the catalog dropped shows "(not offered)" | `hare-chat.ts` (`languageModel`), `core/settings.ts` (save) | truthful |
| `model.reasoningEffort` | The effort the model takes, plus the effort actually sent ("Sent: Low") | `definition/effort.ts` (`effectiveEffort`), `hare-chat.ts` (`providerOptions.reasoningEffort`) | truthful |
| `model.fallbackId` | The fallback model **and the effort its leg is sent**; says so when the fallback is the chat model, so no fallback leg runs | `hare-chat.ts` (fallback leg, `defaultSettingsMiddleware`) | **fixed**: the fallback leg's effort was not stated (the web stated it, the native spec did not) |
| `model.requestTimeoutMs` | Seconds; the hint now says the call is abandoned and the fallback answers only when the call failed before it produced output | `hare-chat.ts` (`timeout.firstChunkMs`, abort signal) | **fixed**: the hint implied the fallback always answers |
| `model.sessionAffinity` | The toggle **and the prompt caching it actually buys** for that model's provider | `hare-chat.ts` (`x-session-affinity`), `definition/sampling.ts` (`effectivePromptCaching`) | **fixed**: only the toggle was shown |
| `model.sampling.*` | The per-leg values after clamping, per leg (primary and fallback) | `definition/sampling.ts` (`effectiveSampling`), `hare-chat.ts` (`defaultSettingsMiddleware`) | **fixed**: the native spec showed the raw values only |
| `model.providerOptions` | Not shown anywhere | validated at save (`core/settings.ts`), **never applied** — the chat-completions path ignores vendor options | listed: a dead field, not a false claim |
| `model.sampling.topK` | Not shown anywhere | rejected at save (`samplingProblem`) | truthful (unusable by design) |
| `model.sampling.stopSequences` | Not shown | `definition/sampling.ts` → `settings.stopSequences` | listed: enforced but not on any surface |
| `name`, `description` | The stored values | `hare-chat.ts` (agent metadata) | truthful |
| `limits.dailyCapUsd` | The cap **and the organization's billing time zone**, which is where the spend day starts | `data/ledger.ts` (`evaluateSpendGate`, `dayStart`) | **fixed**: the hint said "in its time zone", which is the agent's, not the org's |
| `limits.capMode` | Hard / soft events | `data/ledger.ts` | truthful |
| `limits.eventHardCeilingUsd` | The effective ceiling (2× the daily cap by default) | `data/ledger.ts` | truthful |
| `timezone` | The IANA name **and what it affects** (reminders and scheduled tasks; not the spend day) | `hare-chat.ts` (reminders, schedules) | **fixed**: the hint did not say what the time zone is for |
| `instructions` | The stored text | `hare-chat.ts` (system prompt) | truthful |
| `memory.enabled`, `memory.maxTokens` | The stored values | `hare-chat.ts` | truthful |
| `loop.messageConcurrency`, `loop.maxSteps`, `loop.stallTimeoutMs` | The stored values | `hare-chat.ts` | truthful |
| `session.compactAfterTokens`, `session.keepRecentTokens`, `session.trigger`, `session.overflowGuardTokens` | The stored values | `kit/compaction.ts` (`createCompactFunction`), `hare-chat.ts` | truthful |
| `responseSchema` | **A statement of whether a schema is set** (the native catalog has no JSON editor) | `hare-chat.ts` (`TurnConfig.output`), `core/settings.ts` (validated) | **fixed**: it was an unmapped `Unknown` element, a type the native catalog does not render (its own test requires every element type to be one the catalog renders) |
| `tools.*` toggles, `tools.maxResultChars` | The stored values | `hare-chat.ts` (tool set, result cap) | truthful |
| `tools.browserEngine` | The stored engine; the hint says what only Chromium can do | `hare-chat.ts`, `kitesurf.ts` (browser tool) | truthful; no effect while `tools.browser` is off |
| `tools.approval.*` | **The approval mode of every built-in tool** | `definition/approval.ts` (`approvalFor`), `hare-chat.ts` (`needsApproval`) | **fixed**: the modes were enforced but on no native surface (the parity doc noted the gap) |
| `voice.enabled`, `voice.tts.model`, `voice.tts.speaker`, `voice.stt.model`, `voice.plainSpeech`, `voice.minTranscriptChars`, `voice.turnInstructions` | The stored values | `hare-chat.ts` (voice channel, transcriber, speech) | truthful |
| `voice.keyterms` | Not shown | `hare-chat.ts` (`createTranscriber`) | listed: enforced but not on any surface |
| `mcp.servers` (name, url, approval) | The list editor; the per-server approval mode | `hare-chat.ts` (MCP agent) | truthful |
| `mcp.connectTimeoutMs` | Not shown | `hare-chat.ts` (MCP client) | listed: enforced but not on any surface |
| `blocks[]`, `subAgents.*`, `tracing.*` | The web only (`blocks` and `subAgents` are web-only lists; tracing is a web-only admin block) | `hare-chat.ts`, `kit/compaction.ts` | listed: not in the native spec |

### Hardcoded model and voice ids (rule 3)

`packages/definition/src/schema.ts` wrote down four ids: the default fallback model, the STT model, the TTS model
and the TTS speaker. The lint rule that keeps model ids in the catalog (`bunfig.toml`) covered
`packages/templates/src` and `packages/kit/src` — with `packages/kit/src/catalog.ts` as the one allowlisted place
an id is written down — but not `packages/definition/src`, the package that validates ids. So the definition's
defaults were a convention breach as well as a truth risk: the catalog can change the offered models, a literal
cannot.

**Fixed**: the four ids now come from `packages/kit/src/catalog.ts` (`DEFAULT_FALLBACK_MODEL_ID`,
`DEFAULT_STT_MODEL_ID`, `DEFAULT_TTS_MODEL_ID`, `DEFAULT_TTS_SPEAKER`), and a lint rule keeps them there.

## What changed in this PR

| Change | Where |
| --- | --- |
| The default fallback, STT and TTS ids moved to the catalog | `packages/kit/src/catalog.ts`, `packages/definition/src/schema.ts` |
| A lint rule bans model-id literals in `packages/definition/src/**` (test files excepted) | `bunfig.toml` |
| `effortLabel` and `PROVIDER_DEFAULT_TEXT` are shared by the web and the spec | `packages/definition/src/effort.ts`, `apps/hare-web/src/components/agent-settings.tsx` |
| The layout moved to its own module and gained dynamic hints and footers (text computed from the saved definition) | `packages/definition/src/settings-layout.ts`, `packages/definition/src/settings-spec.ts` |
| The fallback leg's effort, the per-leg sampling clamps, the effective prompt caching and the org's billing time zone are stated | `packages/definition/src/settings-layout.ts` |
| The response schema is stated instead of emitted as an unmapped element | `packages/definition/src/settings-layout.ts` |
| The built-in tools' approval modes are on the native surface | `packages/definition/src/settings-layout.ts` |
| The web states the chat leg's sampling clamps too, and its fallback and timeout hints match the spec | `apps/hare-web/src/components/agent-settings.tsx` |
| The spec knows the organization's billing time zone | `packages/core/src/settings.ts`, `packages/definition/src/settings-spec.ts` |
| Tests for each fix, plus a guard that the spec only emits natively renderable element types | `packages/definition/src/settings-truth.test.ts` |

## What is left, and why

1. **`model.providerOptions` is validated but never applied.** The chat-completions path ignores vendor provider
   options, so a definition that carries them cannot change the turn. It is shown nowhere, so no surface makes a
   false claim; either apply it on a provider-native transport or drop the field.
2. **Enforced but not shown anywhere**: `model.sampling.stopSequences`, `voice.keyterms`, `mcp.connectTimeoutMs`.
   Each needs a control the current element vocabulary does not have (a list of strings, a JSON value) or a new
   native component, so they are not in this PR.
3. **Not in the native spec**: `blocks[]`, `subAgents.*`, `tracing.*` are web-only surfaces today. The native spec
   would need a list-of-objects editor and a nested object editor for them.
4. **No JSON editor in the native catalog.** The response schema is therefore stated, not editable, on the native
   surfaces. Adding a JSON component to the hare catalog (one component list shared by every renderer) is the
   follow-up; the web already edits it.
5. **The effort picker's static option list** is the whole effort enum; a client that ignores `optionsBy` would
   show efforts the selected model does not take. The native client honours `optionsBy`, so this is a hardening
   note rather than a defect.

## Guardrails

- `bunfig.toml` bans model-id literals in `packages/definition/src/**` (test files excepted: they name the models
  they exercise). The rule was checked against a deliberate violation.
- `packages/definition/src/settings-truth.test.ts` asserts that the spec only emits element types the native
  catalog renders (`NATIVE_ELEMENT_TYPES`), which is the contract the Swift app's own test checks.
- `packages/definition/src/settings-spec.test.ts` snapshots the whole spec, so an unreviewed change to the layout
  fails the build.
