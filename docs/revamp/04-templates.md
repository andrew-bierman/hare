# Hare revamp 04: templates

Status: plan, 2026-12-21. Companion to `02-architecture.md` (§3 definition, §4 extension tier) and
`03-m1-plan.md` (units). Where they disagree on templates, this doc wins.

Andrew's requirement (2026-12-21): "pretty much everything buildable on CF agents via their templates we need to have
ready to go." This doc inventories what Cloudflare ships, maps each item to a hare template (or says why not),
designs the template system, and sequences the templates behind the capabilities they need.

## 1. What Cloudflare ships

Sources, read 2026-12-21:

- `github.com/cloudflare/agents` at `2a010c5` (2026-12-17, local clone `~/.cache/brainstorm/agents-src`):
  `examples/` (including the 19 early-access `examples/next/*`), `guides/`, `openai-sdk/`, `agent-think/`, and `docs/`.
- `github.com/cloudflare/templates` (agent and AI templates; `agents-starter` now lives in its own repo,
  `cloudflare/agents-starter`, and the `remote-mcp-*` templates live in `cloudflare/ai` under `demos/`).
- `developers.cloudflare.com/agents/` (examples, guides, tools, communication channels, harnesses), through its
  `llms.txt` and the pages it lists.

SDK versions in the monorepo: `agents` 0.37.1, `@cloudflare/think` 0.26.0, `@cloudflare/ai-chat` 0.13.0,
`@cloudflare/voice` 0.5.0 (providers: AssemblyAI, Deepgram, ElevenLabs, Plivo, Telnyx, Twilio), `@cloudflare/codemode`
0.5.10, `@cloudflare/worker-bundler` 0.2.8. Hare pins `agents@0.37.1` and `@cloudflare/think@0.26.0` (03 §1), so the
examples match what hare runs. `agents-starter` still pins `agents` ^0.17, so hare ports its behavior, not its code.

**Count:** 89 deduplicated items. 45 are product-shaped (something a user would pick as a template); the rest are
framework demos. They map to **27 hare templates**: 7 ship in M1 and 20 wait on a capability (§4). Everything else
is a platform feature every agent gets, a demo, or excluded, with the reason in the table.

### Capabilities the items need

Counted over the 89 items (a grouped row counts once; the playground is left out).

| Capability | Items | In hare |
|---|---|---|
| Code execution (codemode, Dynamic Workers, sandbox, containers) | 21 | After M1: extension tier (02 §4) for codemode and Dynamic Workers; containers later still |
| MCP server | 20 | M3 (`createMcpHandler` + hare OAuth provider) |
| Chat agent (AIChatAgent or Think) | 32 | M1 (`HareChat` = Think) |
| Plain `Agent` | 17 | Task host (`HareTask`), after M1 |
| Human-in-the-loop, approvals | 10 | After M1 (tool approvals and workflows) |
| Sub-agents, agents as tools | 10 | After M1 |
| Workspace, files | 8 | M1 (Think workspace, `tools.workspace`); R2-backed files later |
| Voice (STT, TTS, telephony) | 7 | M1 for browser voice (A8); telephony later |
| Schedules | 6 | M1 (reminders) |
| MCP OAuth, as a client | 6 | M1 (A7) |
| Harnesses (Claude Code, Codex, Pi, OpenCode) | 6 | Later; Think is the only harness in M1 |
| Browser | 5 | After M1 |
| Webhooks | 5 | Task host, after M1 |
| Messenger channels (Telegram, Slack) | 4 | After M1, with the credential vault |
| MCP client | 4 | M1 (A7) |
| Workflows | 3 | After M1 |
| RAG, AI Search | 3 | After M1 |
| x402 payments | 3 | Not planned until there is demand |
| Web search and fetch | 2 | M1 (A6) |
| Email, push, structured input, MPP, A2A | 1 each | After M1 (push in M2) |

Gaps upstream: there is no runnable example for AI Search through the `AI_SEARCH` binding, for MPP payments, or for
the Slack agent (docs only), and none for Discord. Hare writes those templates itself when their capability lands.

### Inventory

Kind: **Product** = a user would pick it as a template; **Demo** = it shows one framework feature. Hare: the hare
template it becomes (**bold** = ships in M1), or what happens to it instead.

| # | Name | Source(s) | What it does | SDK features | Bindings / secrets | Kind | Hare |
|---|---|---|---|---|---|---|---|
| 1 | agents-starter (chat agent) | github.com/cloudflare/agents-starter (separate repo, on agents ^0.17.4 / ai-chat ^0.9.3, behind the monorepo); docs `examples/chat-agent`, `getting-started/quick-start` | General chat assistant: streaming, server/client/approval tools, image input (vision), reasoning display, scheduled reminders | AIChatAgent; HITL; schedules; resumable streams | AI, DO | Product | **`assistant`** (M1) |
| 2 | ai-chat | agents `examples/ai-chat` | Reference AIChatAgent app: server/client/approval tools, one-shot browser automation (`browser_execute`), codemode, message pruning, resumable + eviction recovery | AIChatAgent; browser; code execution; HITL; resumable streams | AI, BROWSER, LOADER, DO | Product | `coder` (T3) |
| 3 | multi-ai-chat | agents `examples/multi-ai-chat` | ChatGPT-style inbox: per-user Inbox with one sub-agent per chat, nested Researcher helper | AIChatAgent; sub-agents; state sync | AI, DO | Product | platform: multi-thread inbox (post-M1) |
| 4 | agents-as-tools | agents `examples/agents-as-tools` | Think assistant delegating to Researcher sub-agents with `agentTool()`, streamed inline timelines, drill-in | Think; sub-agents | AI, DO | Product | `research-team` (T5) |
| 5 | sandbox-coding-agent | agents `examples/sandbox-coding-agent`; docs `tools/sandbox` | Think orchestrator delegates coding tasks to Claude Code running in one container per task, with parallel fan-out and diff comparison; Anthropic egress goes through AI Gateway | Think; sub-agents; code execution | AI (gateway), DO, Containers (Sandbox) | Product | `coding-sandbox` (T14) |
| 6 | workspace-chat | agents `examples/workspace-chat`; docs `tools/filesystem` (NotesAgent) | Chat with a persistent virtual filesystem (read/ls/grep/write/edit), JS `exec` in a Dynamic Worker, git | AIChatAgent; workspace/files; code execution | AI, LOADER, DO | Product | **`notes`** (M1, file tools); exec in `coder` (T3) |
| 7 | worker-bundler-playground | agents `examples/worker-bundler-playground` | Describe a Worker in natural language, then the AI generates, bundles and runs it | AIChatAgent; code execution; workspace/files | AI, LOADER, DO | Product | `worker-builder` (T3) |
| 8 | codemode (project manager) | agents `examples/codemode` | Project-management chat where the LLM writes code against SQLite-backed tools through one "write code" tool | AIChatAgent; code execution | AI, LOADER, DO | Product | `project-manager` (T3) |
| 9 | codemode-mcp-openapi | agents `examples/codemode-mcp-openapi` | Turns any OpenAPI spec into an MCP server with `search` and `execute` tools | MCP server; code execution | LOADER | Product | `openapi-mcp` (T11) |
| 10 | codemode-mcp | agents `examples/codemode-mcp`; docs `model-context-protocol/guides/build-codemode-mcp-server` | Wraps any MCP server so it exposes one `code` tool | MCP server; code execution | LOADER | Demo | platform: codemode over MCP tools (C-code) |
| 11 | codemode-connectors | agents `examples/codemode-connectors` | Class-based connectors (a GitHub-like MCP server, browser) exposed as SDK globals inside the codemode sandbox | AIChatAgent; code execution; MCP server; browser | AI, BROWSER, LOADER, DO | Demo | demo (C-code) |
| 12 | codemode-browser | agents `examples/codemode-browser` | Codemode run in a browser iframe sandbox as a client tool | AIChatAgent; code execution | AI, DO | Demo | demo |
| 13 | browser-live-view (browser agent) | agents `examples/browser-live-view`; docs `examples/browser-agent`, `tools/browser` | Think agent drives Chrome over CDP with LLM-written code, and hands off to a human through Live View for login, CAPTCHA or MFA | Think; browser; code execution; HITL | AI, BROWSER, LOADER, DO (the docs page also shows optional BROWSERBASE_API_KEY) | Product | `browser-agent` (T4) |
| 14 | browser-quick-actions | agents `examples/browser-quick-actions` (**deprecated**) | Stateless page-to-Markdown, links, extract, screenshot and "ask AI" | Agent; browser | BROWSER, AI, DO | Demo (deprecated) | demo, deprecated |
| 15 | web-research | agents `examples/web-research`; docs `tools/web-search` | Chat that answers from the live web with citations, plus a results panel | AIChatAgent; web search/fetch | AI, DO | Product | **`web-researcher`** (M1) |
| 16 | web-fetch-lab | agents `examples/web-fetch-lab`; docs `tools/web-fetch` | Workbench for the `web_fetch` and `web_search` tools, with a URL lab and a corpus test runner | AIChatAgent; web search/fetch | AI, DO | Demo | demo (covered by `web-researcher`) |
| 17 | email-agent | agents `examples/email-agent`; docs `examples/email-agent`, `communication-channels/email`; playground Receive / Secure Replies | Sends email with `sendEmail()`, routes inbound mail with `routeAgentEmail()`, parses MIME, uses HMAC-signed secure replies | Agent; email | send_email (Email Service), Email Routing rule, DO, EMAIL_SECRET | Product | `email-agent` (T7) |
| 18 | slack-agent | docs `examples/slack-agent`, `communication-channels/slack` (no repo example) | Slack bot through a `SlackAgent` class: OAuth install, Events API, DMs and mentions | Agent; messenger channels; webhooks | DO, OPENAI_API_KEY, SLACK_CLIENT_ID/SECRET, SLACK_SIGNING_SECRET | Product | `slack-bot` (T8) |
| 19 | think-chat-sdk | agents `examples/think-chat-sdk`; docs `think/messengers`, `communication-channels/chat-sdk` | Think support agent with Telegram ingress (`getMessengers()`), plus a dashboard | Think; messenger channels; webhooks | AI, DO, TELEGRAM_BOT_TOKEN/USERNAME/WEBHOOK_SECRET_TOKEN | Product | `telegram-bot` (T8) |
| 20 | chat-sdk-messenger | agents `examples/chat-sdk-messenger` | Chat SDK runtime inside an Agent: ingress agent, state sub-agent, Think conversation agent per thread (Telegram adapter; adapter-agnostic) | Think; Agent; messenger channels; sub-agents; webhooks | AI, DO, TELEGRAM_* | Product | platform: channel runtime (C-channels) |
| 21 | github-webhook | agents `examples/github-webhook`; docs `communication-channels/webhooks` | One agent per repo: receives GitHub webhooks, verifies HMAC, stores events in SQLite, live dashboard | Agent; webhooks; state sync | DO, GITHUB_WEBHOOK_SECRET | Product | `github-webhooks` (T9) |
| 22 | agent-think (GitHub issue bot) | agents `agent-think/` (top-level dir, not under examples) | Production Think bot: `@agent-think` in an issue comment reproduces or fixes the issue in a pre-warmed container and reports back as a GitHub App | Think; webhooks; code execution; workspace/files; sub-agents | AI, LOADER, DO (Think/Workspace/CommandCenter/WarmPool), Containers (Sandbox), R2 (skills), GITHUB_AUTH binding, ASSETS | Product (internal) | `github-issue-bot` (T14) |
| 23 | push-notifications | agents `examples/push-notifications`; docs `webhooks/push-notifications` | Reminders that arrive as Web Push notifications even when the tab is closed | Agent; schedules; push notifications; state sync | DO, VAPID_PUBLIC/PRIVATE_KEY, VAPID_SUBJECT | Product | platform: push (M2); adds push to `planner` |
| 24 | structured-input | agents `examples/structured-input` | Intake and onboarding forms rendered from client tools (choice, yes/no, text, rating) | AIChatAgent; structured input | AI, DO | Product | `intake-forms` (T6) |
| 25 | think-workflows | agents `examples/think-workflows`; docs `think/workflows` | `ThinkWorkflow`: one durable reasoning step, human approval, then a deterministic side effect (report) | Think; workflows; HITL | AI, DO, Workflows | Product | `approval-report` (T6) |
| 26 | workflows (multi-task approval) | agents `examples/workflows`; docs `agent-class/run-workflows` | Many concurrent AgentWorkflows with live progress, a per-workflow approval gate and a paginated list | Agent; workflows; HITL; state sync | DO, Workflows | Demo | demo (C-workflows) |
| 27 | human-in-the-loop guide | agents `guides/human-in-the-loop`; docs `concepts/agentic-patterns/human-in-the-loop` | `needsApproval` server tools and `onToolCall` client tools | AIChatAgent; HITL | DO, OPENAI_API_KEY | Demo | platform: tool approvals (C-workflows) |
| 28 | think-tool-search | agents `examples/think-tool-search` | `search_tools` / `call_tool` over a catalog of 30 tools with per-user reachability and approvals (stable prompt cache) | Think; HITL | AI, DO | Demo | platform: tool search (M1, A6) |
| 29 | think-submissions | agents `examples/think-submissions`; docs `think/programmatic-submissions`, `think/scheduled-tasks` | Durable programmatic turns: ACK, idempotency key, status, cancel, recurring task | Think; schedules | AI, DO | Demo | platform: programmatic turns (C-task) |
| 30 | voice-agent | agents `examples/voice-agent`; docs `examples/voice-agent`, `communication-channels/voice` | Real-time voice assistant in a DO with interruptions, spoken reminders and weather; pluggable STT/TTS | voice; schedules; multi-model | AI, DO; optional ASSEMBLYAI/TELNYX/ELEVENLABS/DEEPGRAM keys, CLOUDFLARE_REALTIME_SFU_* | Product | **`voice-assistant`** (M1) |
| 31 | voice-agent-template (Docs voice agent "Arya") | cloudflare/templates `voice-agent-template` | Fixed backend-only Cloudflare Docs voice agent (Flux STT, gpt-oss-20b) using `@cloudflare/voice` and the MCP SDK | voice; MCP client | DO, VOICE_AGENT_TOKEN secret (Workers AI) | Product | covered by `voice-assistant` + `mcp-connector` |
| 32 | voice-input | agents `examples/voice-input` | Dictation: microphone to DO to Workers AI STT to a textarea | voice | AI, DO | Demo | platform: dictation in the composer (post-M1) |
| 33 | plivo-voice-agent | agents `examples/plivo-voice-agent` | Phone (PSTN) voice agent through Plivo; all models on Workers AI | voice | AI, DO, PLIVO_AUTH_ID/TOKEN, PLIVO_PHONE_NUMBER | Product | `phone-agent` (T12) |
| 34 | telnyx-voice-agent | agents `examples/telnyx-voice-agent` | Phone call through a browser-side Telnyx WebRTC bridge, Telnyx STT/TTS and Workers AI | voice | AI, DO, TELNYX_API_KEY, TELNYX_CREDENTIAL_CONNECTION_ID | Product | `phone-agent` (T12) |
| 35 | call-my-agent | agents `openai-sdk/call-my-agent` | Phone-callable agent using the OpenAI Agents SDK and Twilio | voice | DO, OPENAI_API_KEY, Twilio account | Product | `phone-agent` (T12) |
| 36 | elevenlabs-starter | agents `examples/elevenlabs-starter` | Hackathon kit with four agents: voice chat (STT), soundscape generator, AI character creator, music composer | AIChatAgent; voice; workspace/files | AI, R2 (AUDIO_BUCKET), DO ×4, ELEVENLABS_API_KEY | Product | `media-studio` (T13) |
| 37 | mcp-worker (stateless MCP server) | agents `examples/mcp-worker`; docs `model-context-protocol/guides/remote-mcp-server`; cloudflare/ai `demos/remote-mcp-authless` | Simplest stateless MCP server through `createMcpHandler`, plus a tool-tester UI | MCP server | none | Product | `mcp-server` (T11) |
| 38 | mcp-worker-authenticated | agents `examples/mcp-worker-authenticated`; docs `guides/securing-mcp-server` | MCP server behind OAuth 2.1 (`workers-oauth-provider`), with auth context available in tools | MCP server; MCP OAuth | KV (OAUTH_KV) | Product | `mcp-server` (T11), OAuth on |
| 39 | remote-mcp-{github-oauth, google-oauth, auth0, authkit, logto, server-descope-auth, cf-access, cf-access-self-hosted, server, mcp-server-bearer-auth} | cloudflare/ai `demos/*` (10 variants; same shape, different identity provider) | Remote MCP server with a third-party login | MCP server; MCP OAuth | KV (OAUTH_KV), sometimes AI/ASSETS, IdP client ID/secret | Product (one template, IdP as a parameter) | `mcp-server` (T11), IdP as a setting |
| 40 | mcp-slack-oauth | cloudflare/ai `demos/mcp-slack-oauth` | Slack MCP server (read and post messages) behind Slack OAuth | MCP server; MCP OAuth | KV, SLACK_CLIENT_ID/SECRET | Product | `mcp-server` (T11) variant |
| 41 | mcp-stytch-{b2b-okr-manager, consumer-todo-list} | cloudflare/ai `demos/*` | App with a REST API, a web UI and an MCP server sharing one Stytch auth (OKR manager / todo list) | MCP server; MCP OAuth | KV, ASSETS, Stytch keys | Product | demo (covered by `mcp-server`) |
| 42 | remote-mcp-server-autorag | cloudflare/ai `demos/remote-mcp-server-autorag` | MCP server exposing AutoRAG (AI Search) retrieval behind OAuth | MCP server; MCP OAuth; RAG | AI (AutoRAG), KV, ASSETS | Product | `knowledge-base` (T10), exposed over MCP by T11 |
| 43 | nlweb-template | cloudflare/templates `nlweb-template` (**unmaintained**) | NLWeb conversational site search over AutoRAG, exposed over MCP | MCP server; RAG | AI, AI Search (RAG_ID), ASSETS | Product (deprecated) | excluded (unmaintained); covered by `knowledge-base` |
| 44 | AI Search tool | docs `tools/ai-search` (no runnable example) | Give an agent retrieval through the `AI_SEARCH` binding | RAG | AI_SEARCH | Product (needs a template) | `knowledge-base` (T10) |
| 45 | mcp-client (MCP connector hub) | agents `examples/mcp-client`; docs `guides/connect-mcp-client`, `guides/oauth-mcp-client`; cloudflare/ai `demos/mcp-client`; `examples/next/mcp-client` (Lifecycle) | Agent connects to remote MCP servers at runtime, handles OAuth, aggregates tools, prompts and resources, relays elicitation to the UI | Agent; MCP client; MCP OAuth; elicitation; state sync | DO | Product | **`mcp-connector`** (M1) |
| 46 | mcp-rpc-transport | agents `examples/mcp-rpc-transport` | Chat agent calls an McpAgent in the same Worker over RPC | AIChatAgent; MCP server; MCP client | AI, DO | Demo | demo |
| 47 | mcp (stateful McpAgent) | agents `examples/mcp` (**deprecated**) | Stateful counter MCP server with tools and resources | MCP server; state sync | DO | Demo (deprecated) | demo, deprecated |
| 48 | mcp-server (raw SDK) | agents `examples/mcp-server` | Stateless MCP server on the MCP SDK alone, without the Agents SDK | MCP server | none | Demo | demo |
| 49 | mcp-elicitation (legacy) | agents `examples/mcp-elicitation` | Pushed `elicitation/create` with form and URL modes | MCP server; elicitation | DO | Demo | demo |
| 50 | mcp-elicitation-mrtr | agents `examples/mcp-elicitation-mrtr` | Stateless elicitation through multi-round-trip `input_required` | MCP server; elicitation | none | Demo | demo (elicitation joins `mcp-connector` later) |
| 51 | python-workers-mcp | cloudflare/ai `demos/python-workers-mcp` | FastMCP server on a Python Worker | MCP server | DO | Demo | excluded (Python Worker) |
| 52 | chatgpt-app (chess) | agents `openai-sdk/chess-app`; docs `examples/chatgpt-app` | Multiplayer chess as a ChatGPT App: McpAgent serves a UI widget, an Agent is the game engine | MCP server; state sync | DO, ASSETS | Product | `mcp-app` (T11) |
| 53 | pizzaz (ChatGPT Apps widgets) | agents `openai-sdk/pizzaz` | ChatGPT Apps SDK widget gallery over MCP | MCP server | DO | Demo | demo |
| 54 | webmcp | agents `examples/webmcp` (**experimental**) | Bridges McpAgent tools to Chrome `navigator.modelContext`, alongside page tools | MCP server; WebMCP | DO | Demo | demo, experimental |
| 55 | webmcp-react | agents `examples/webmcp-react` | Todo app whose actions are exposed to in-browser AI through WebMCP | WebMCP | none | Demo | demo |
| 56 | x402-mcp (paid tools) | agents `examples/x402-mcp`; docs `tools/payments/x402/charge-for-mcp-tools`, `pay-from-agents-sdk` | MCP server with free and paid tools (`paidTool`), plus a paying client agent with a confirmation modal | MCP server; MCP client; x402; HITL | DO, MCP_ADDRESS, CLIENT_TEST_PK (wallet) | Product | `paid-tools` (T15) |
| 57 | x402 (HTTP) | agents `examples/x402`; docs `x402/charge-for-http-content` | A Hono route paywalled with x402; the agent pays automatically with `wrapFetchWithPayment` | Agent; x402 | DO, SERVER_ADDRESS, CLIENT_TEST_PK | Demo | `paid-tools` (T15) |
| 58 | x402-proxy-template | cloudflare/templates `x402-proxy-template` | Transparent proxy that puts payment-gated routes and JWT auth in front of an origin | x402 | Service binding (ORIGIN_SERVICE), Coinbase x402 config | Product | excluded (a proxy, not an agent) |
| 59 | MPP payments | docs `tools/payments/mpp/*` (no runnable example) | Machine Payments Protocol (stablecoin, Stripe card): accept payments and pay from an agent | MPP payments | Stripe/MPP credentials | Product (needs a template) | `paid-tools` (T15) |
| 60 | a2a | agents `examples/a2a`; playground "Integration Stories" (no CF docs page) | Agent exposed as an A2A server (agent card, JSON-RPC, SSE) with a browser A2A client | Agent; A2A | AI, DO | Demo (thin; product-shaped as "A2A endpoint" add-on) | platform: A2A agent card for every agent (post-M1) |
| 61 | dynamic-tools | agents `examples/dynamic-tools` | Server accepts tool schemas the embedding client registers at runtime (the SDK/platform pattern) | AIChatAgent | AI, DO | Demo (highly relevant to a platform) | platform: client-registered tools (native SDK, M2) |
| 62 | computer-skills | agents `examples/computer-skills`; docs `skills/sources/computer` | Think agent whose Agent Skills are files in its Computer workspace | Think; workspace/files; code execution | AI, LOADER, DO | Demo | platform: skills (C-code) |
| 63 | r2-skills | agents `examples/r2-skills`; docs `skills/sources/r2` | Think agent that loads Agent Skills from an R2 bucket | Think; workspace/files; code execution | AI, LOADER, R2, DO | Demo | platform: skills (C-code) |
| 64 | dynamic-workers | agents `examples/dynamic-workers` | Spins up a sandboxed one-off isolate with `LOADER.load()` and no outbound access | code execution | LOADER | Demo | demo (extension tier) |
| 65 | dynamic-workers-playground | agents `examples/dynamic-workers-playground` | Write, bundle and run Worker code at runtime, with streamed logs | code execution | LOADER, DO | Demo | demo (extension tier) |
| 66 | resumable-stream-chat | agents `examples/resumable-stream-chat`; docs `resumable-streaming` | Long response that resumes after a refresh or reconnect | AIChatAgent; resumable streams | AI, DO, OPENAI_API_KEY | Demo | platform: Think resumable streams (M1) |
| 67 | context-overflow-recovery | agents `examples/context-overflow-recovery`; docs `think/recovery` | Think recovers from a context-window overflow in the middle of a turn | Think | AI, DO | Demo | platform: Think recovery (M1) |
| 68 | auth-agent | agents `examples/auth-agent`; docs `runtime/routing/authentication` | Chat gated by GitHub OAuth and an httpOnly cookie; the Worker picks the user-scoped DO | AIChatAgent | AI, DO, GITHUB_CLIENT_ID/SECRET | Demo | platform: hare auth (F3/F4) |
| 69 | anthropic-patterns | agents `guides/anthropic-patterns`; cloudflare/ai `demos/{prompt-chaining, routing, parallelisation, orchestrator-workers, evaluator-optimiser}` | Five "building effective agents" patterns | Agent; multi-model; sub-agents | DO, OPENAI_API_KEY, AI_GATEWAY_TOKEN | Demo | demo (patterns behind `research-team`) |
| 70 | openai-sdk/{basic, handoffs, streaming-chat, llm-as-a-judge, human-in-the-loop} | agents `openai-sdk/*` | OpenAI Agents SDK running inside an Agent DO: handoffs, judge loop, HITL approvals | Agent; HITL (one); sub-agents (handoffs) | DO, OPENAI_API_KEY | Demo | excluded (OpenAI Agents SDK harness) |
| 71 | agent-scheduler / agent-task-manager(-human-in-the-loop) | cloudflare/ai `demos/*` (older SDK) | Schedule tasks and manage a task list in natural language, optionally with confirmations | Agent; schedules; HITL | AI, DO | Product (superseded by agents-starter) | **`planner`** (M1) |
| 72 | playground | agents `examples/playground` | Kitchen sink: state, callable, streaming, schedules, SQL, routing, retries, fibers, supervisor/rooms/fan-out/pipeline, chat, codemode, agent tools, Think+Computer, MCP server/client/OAuth, workflows, email, A2A, x402, push, voice | (nearly all) | AI, many DOs, Workflows, Email, OPENAI_API_KEY, EMAIL_SECRET | Demo | demo (kitchen sink) |
| 73 | tictactoe | agents `examples/tictactoe` | GPT-4o plays tic-tac-toe against a human | Agent; state sync | DO, OPENAI_API_KEY | Demo | demo |
| 74 | vue-chat | agents `examples/vue-chat` | Vue client for AIChatAgent | AIChatAgent | AI, DO | Demo | demo |
| 75 | cross-domain | agents `examples/cross-domain` | Cross-origin WebSocket and HTTP to an agent (`cors: true`) | Agent | DO | Demo | demo |
| 76 | deploy-churn | agents `examples/deploy-churn` | Reliability harness: chat recovery while real deploys run mid-turn | Think; sub-agents; resumable streams | AI, DO, ANTHROPIC_API_KEY | Demo | demo |
| 77 | next/lifecycle, schedules, queue, tasks, streams, sessions, websockets | agents `examples/next/*`; docs `runtime/capabilities/*`, `runtime/lifecycle/*` | Lifecycle capabilities composed on a plain DurableObject (Scheduler, Queue, Tasks, Streams, Sessions, WebSockets/Cap'n Web) | Agent (Lifecycle); schedules; state sync; resumable streams | DO | Demo (7 examples) | demo (7 examples) |
| 78 | next/routing | agents `examples/next/routing` | One DO per chat plus a per-user hub with a push-based catalog (the recommended successor to multi-ai-chat) | Agent (Lifecycle); sub-agents; state sync | DO | Demo (platform-relevant) | platform: multi-thread hub (post-M1) |
| 79 | next/dynamic-agents | agents `examples/next/dynamic-agents` | A supervisor runs user-submitted agent code as facets: isolated storage, supervised abort, code upgrades | sub-agents; code execution | DO, LOADER | Demo (very platform-relevant) | platform: extension tier |
| 80 | next/harnesses/container (Claude Code / Codex) | agents `examples/next/harnesses/container`; docs `harnesses/claude-code`, `harnesses/codex` | Claude Code or Codex in a Container, driven from a DO and resumed across containers | harness; code execution | DO, Containers, ANTHROPIC_API_KEY / OpenAI key | Product | `coding-sandbox` (T14) |
| 81 | next/harnesses/{codex (wasm), opencode, pi, think} | agents `examples/next/harnesses/*`; docs `harnesses/{codex, opencode, pi, think}` | Alternative agent loops on a plain DO, with Workspace tools and Workers AI | harness; workspace/files; code execution | AI, LOADER, DO | Demo (4) | platform: harness choice (Pi/OpenCode, later) |
| 82 | next/harnesses/self-modifying | agents `examples/next/harnesses/self-modifying`; docs `harnesses/self-modifying` | Editable harness revisions run in fresh Dynamic Workers, with auto-discovered custom tools | harness; code execution | AI, LOADER, DO | Demo | demo |
| 83 | next/tools/browser | agents `examples/next/tools/browser` | pi agent with a container workspace and a persistent browser that opens its own dev server and docs | harness; browser; code execution; workspace/files | AI, BROWSER, LOADER, DO | Demo | demo |
| 84 | next/models | agents `examples/next/models`; docs `models/*` | `createAI` for the AI SDK and pi-ai: Workers AI `@cf/` IDs, other vendors through AI Gateway | multi-model | AI (+ AI Gateway) | Demo | platform: model catalog (A3, A9) |
| 85 | next/channels | agents `examples/next/channels`; docs `think/channels` | Agents on different harnesses served through one ChannelGateway to browser and terminal clients | Think; harness; messenger channels | AI, DO | Demo | platform: channels (C-channels) |
| 86 | Exo / Nanocode harnesses | docs `harnesses/exo`, `harnesses/nanocode` (third-party, no CF example) | External harnesses (Rust/WASM) hosted on DOs and Sandboxes | harness; code execution | DO, Containers, AI_GATEWAY_ID | Demo (external) | excluded (third-party harnesses) |
| 87 | llm-chat-app-template | cloudflare/templates `llm-chat-app-template` | Plain Worker with SSE chat on Workers AI (no Agents SDK) | (none) | AI, ASSETS | Product (minimal) | covered by `assistant` |
| 88 | workflows-starter-template | cloudflare/templates `workflows-starter-template` | Plain Workflows with live status through a DO (not AgentWorkflow) | workflows | Workflows, DO | Demo | demo |
| 89 | agent-visibility / commerce-llms-txt / agent-commerce-analytics / ai-brand-visibility | cloudflare/templates (4 templates) | "Agent-readiness" tools: llms.txt, a JSON index, analytics for AI shopping agents, brand mentions across GPT/Claude/Gemini/Llama/Mistral | multi-model (brand-visibility only) | AI, KV, Queue (brand-visibility) | Product (not Agents-SDK agents) | excluded (not Agents SDK agents) |

## 2. Template system

Builds on 02 §3: a template is a partial definition plus locks, and an agent's version is template ⊕ overrides,
resolved, validated, and stored whole. This section fixes the shape and adds capabilities and the optional extension.

### Shape

```ts
// packages/templates/src/types.ts
export type Capability =
  | 'chat' | 'web' | 'reminders' | 'workspace' | 'mcp-client' | 'voice'          // M1
  | 'gateway-models' | 'code' | 'browser' | 'subagents' | 'workflows' | 'approvals' // after M1
  | 'email' | 'channels' | 'task-host' | 'webhooks' | 'ai-search' | 'mcp-server'
  | 'telephony' | 'containers' | 'push' | 'payments'

export interface Template {
  id: string                       // 'web-researcher'
  version: number                  // bumped on any change; agents record the version they came from
  title: string
  description: string
  category: 'general' | 'research' | 'productivity' | 'voice' | 'integrations' | 'support' | 'developer'
  host: 'chat' | 'task' | 'mcp'    // M1: 'chat' only (02 §2 host classes)
  requires: Capability[]           // offered only when every one is live
  definition: DeepPartial<AgentDefinition>
  locked: JsonPointer[]            // paths the agent cannot override, e.g. '/voice/enabled'
  setup: SetupStep[]               // checklist shown after create: 'add-mcp-server', 'enable-voice', 'fill-block:product', …
  starters: string[]               // conversation starters (old hare `agents.conversationStarters`)
  secrets: { name: string; label: string }[]  // vault refs, from the credential vault onward; [] in M1
  extension?: { entry: string }    // optional hare-authored extension, built at release (below)
  upstream?: { repo: string; path: string; commit: string }  // the Cloudflare example it follows
}
```

### Rules

- **Templates are code.** Each lives in `packages/templates/src/<id>/template.ts`, and the registry is one exported
  array. There is no templates table: a template ships with a deploy, and an agent row records `template_id` and
  `template_version`. A new template version never changes existing agents; an "update available" prompt comes later
  with version rollback (03 §11).
- **Capabilities gate the picker.** `@hare/definition` exports `LIVE_CAPABILITIES`. It is derived from what the
  definition schema and the host support, plus an env flag per capability, so a capability can ship dark. The
  "New agent" picker lists only templates whose `requires` are all live; the others are not shown. Templates for
  future capabilities can be written ahead of time and light up when the capability lands.
- **`requires` must match the definition.** A test checks that the capabilities a template's definition switches on
  (voice enabled → `voice`, MCP servers → `mcp-client`, workspace → `workspace`, …) are all in `requires`, and
  nothing more.
- **Locks** follow 02 §3: `resolve(template, overrides)` rejects an override on a locked path. M1 templates lock
  only what defines them (`/voice/enabled` on `voice-assistant`).
- **Metering comes from capabilities**, not templates. A template has no prices of its own: it costs what its
  meters cost (tokens, web search, voice seconds, later browser seconds, Dynamic Worker days, emails, telephony
  minutes). The picker shows the meters a template will use.
- **Extensions (optional).** A template that needs its own tools (intake forms, a project-manager database, a
  domain API) ships them as an extension in `packages/templates/src/<id>/extension/`. It is bundled at release by the
  same build as tenant extensions (02 §4), stored by digest, and loaded through the same `LimitedLoader` with the same
  limits and network allowlist. Hare's own extensions get no extra privilege, so there is one sandbox path. Until the
  extension tier exists, a template may only use platform tools and MCP, which is why every M1 template is
  definition-only.
- **Upstream coverage stays true.** `scripts/check-template-coverage.ts` lists the Cloudflare examples directories
  and fails when one is missing from `templates/upstream.json`, the mapping in §1. A new upstream example then needs a
  decision (template, platform feature, demo, or excluded) before the next template PR merges.

### Tests every template gets

One test file iterates the registry:

1. The template resolves to a valid `AgentDefinitionV1` with no overrides, and round-trips.
2. An override on a locked path is rejected; any other override parses.
3. `requires` equals the capabilities the definition uses.
4. The default model is in `offeredModels('chat')` from the catalog fixture.
5. Starters are non-empty, and `setup` steps name known step ids.
6. For each live template: a stub-model turn in workerd (Tern's `test/worker.ts` pattern) runs end to end, and each
   tool the template turns on is reachable through tool search.

## 3. M1 templates

All definition-only, and all on Workers AI. The defaults are the `assistant`'s (03 §3) unless listed.

| Template | From | Definition (beyond the defaults) | Requires | Setup | Meters | Unit |
|---|---|---|---|---|---|---|
| **`assistant`** | agents-starter (#1), llm-chat-app (#87), old hare `general-assistant` | Defaults: memory, web, reminders, tool search | chat, web, reminders | — | tokens, web search | A1 (moves into the registry in T0) |
| **`web-researcher`** | web-research (#15) | Instructions: search, fetch, cite every claim with its URL. `tools.webSearch` and `webFetch` on, `reminders` off, `loop.maxSteps` 15, `tools.maxResultChars` 12 000 | chat, web | — | tokens, web search per call | T1 |
| **`notes`** | workspace-chat (#6) file tools, docs `tools/filesystem` | Instructions: keep notes as files and read before answering. `tools.workspace` on, web off | chat, workspace | — | tokens (workspace storage is in the DO, covered by the flat platform fee) | T1 |
| **`planner`** | agent-scheduler (#71), push-notifications (#23) minus push | Instructions: track tasks, set reminders. Writable block `tasks` (2 000 tokens), reminders on (10 per thread, 5-minute minimum) | chat, reminders | — | tokens; reminder turns are charged like user turns | T1 |
| **`support`** | old hare `customer-support` and `sales-assistant` | Instructions from the old templates. Read-only block `product` (8 000 tokens) that an admin fills in; memory off; web fetch on | chat, web | `fill-block:product` | tokens | T1 |
| **`mcp-connector`** | mcp-client (#45) | Instructions: use connected tools, explain what each server can do. Tool search on; `mcp.servers` empty until setup | chat, mcp-client | `add-mcp-server` (OAuth through A7) | tokens (MCP servers bill their owners) | T2 |
| **`gemini-docs`** | Google's public Gemini API docs MCP server (`https://gemini-api-docs-mcp.dev`) | Instructions: search the docs, read the section, name the page; never answer from memory. `mcp.servers` prefilled with that server (Streamable HTTP, no auth, `approval: always` because its two read-only tools carry no annotations), web off | chat, mcp-client | — | tokens | Added after M1 |
| **`voice-assistant`** | voice-agent (#30), voice-agent-template (#31) | `voice.enabled` on and locked, `plainSpeech` on, Workers AI STT and TTS from the catalog, reminders on | chat, voice, reminders | `enable-voice` (org flag, admin) | tokens, voice seconds | T2 |

`support` is for an org's own team in M1. A public, customer-facing support agent needs the embed and channel work
after M1.

## 4. Later templates, by capability

Each row is one T unit after M1. A capability unit (C-…) builds the capability once for every template and agent;
its scope is planned when its milestone starts (02 §12).

| Unit | Templates | Upstream | Capability unit it waits on | Definition and bindings hare adds | New meters |
|---|---|---|---|---|---|
| **T3** | `coder`, `project-manager`, `worker-builder` | ai-chat (#2), codemode (#8), worker-bundler-playground (#7), workspace-chat exec (#6), skills (#62, #63) | **C-code**: extension tier with `LOADER` (02 §4), codemode tool, skills from the workspace or R2 | `tools.codeExecution` (`exec` in a Dynamic Worker, no network unless allowlisted), `skills` source | `dw_day`, `ext_cpu_ms` |
| **T4** | `browser-agent` | browser-live-view (#13) | **C-browser**: `BROWSER` binding, CDP tools, Live View hand-off | `tools.browser` with host allowlist and session cap | `browser_sec` |
| **T5** | `research-team` | agents-as-tools (#4), patterns (#69) | **C-subagents**: `agentTool()` children under the same org and ledger | `subagents: [{ templateId, maxTurns }]` | tokens per child turn, charged to the parent's turn |
| **T6** | `intake-forms`, `approval-report` | structured-input (#24), think-workflows (#25), workflows (#26) | **C-workflows** + **C-approvals**: `ThinkWorkflow`, `needsApproval` tools, client-rendered form parts in web and SwiftUI | `approvals` per tool; workflow steps | Workflow steps (flat) |
| **T7** | `email-agent` | email-agent (#17) | **C-email**: Email Routing to `{agent}@` a hare domain, `send_email`, HMAC secure replies | `channels.email` (address, allowed senders) | per email sent |
| **T8** | `slack-bot`, `telegram-bot` | slack-agent (#18), think-chat-sdk (#19), chat-sdk-messenger (#20) | **C-channels** + credential vault: per-org bot tokens and webhook secrets | `channels.slack` / `channels.telegram` with vault refs | tokens (messages are turns) |
| **T9** | `github-webhooks` | github-webhook (#21), think-submissions (#29) | **C-task**: `HareTask` host, signed webhook intake, idempotent programmatic turns | `host: 'task'`, `events` with secret ref | tokens; intake rate-limited |
| **T10** | `knowledge-base` | AI Search tool (#44), autorag MCP (#42), old hare `knowledge-base` | **C-ai-search**: per-org AI Search instance, upload UI, `AI_SEARCH` tool | `knowledge: { sources }` | storage and queries |
| **T11** | `mcp-server`, `openapi-mcp`, `mcp-app` | mcp-worker (#37, #38), remote-mcp IdP variants (#39–#41), codemode-mcp-openapi (#9), chatgpt-app (#52) | **C-mcp-server** (M3): `createMcpHandler` at `/mcp/{agentId}` with hare's OAuth provider; `openapi-mcp` also needs C-code | `host: 'mcp'`, exposed tools, auth mode | tokens when tools call models; requests rate-limited |
| **T12** | `phone-agent` | plivo (#33), telnyx (#34), call-my-agent (#35) | **C-telephony**: number provisioning, a provider per org through the vault | `voice.telephony` | `voice_sec` + carrier minutes |
| **T13** | `media-studio` | elevenlabs-starter (#36) | A9 gateway voices + R2-backed files | `tools.media` | gateway TTS and sound at gateway cost |
| **T14** | `coding-sandbox`, `github-issue-bot` | sandbox-coding-agent (#5), agent-think (#22), container harnesses (#80) | **C-containers**: Sandbox containers, harness choice (Claude Code, Codex) behind the client protocol | `harness`, `sandbox` limits | `sandbox_sec` |
| **T15** | `paid-tools` | x402-mcp (#56), x402 (#57), MPP (#59) | **C-payments**: wallets and payouts. Not planned until there is demand, because it moves money on behalf of tenants | — | — |

Platform features that come from the inventory but are not templates, because every agent gets them: tool search
and resumable streams (M1), multi-thread inboxes (#3, #78), A2A agent cards (#60), client-registered tools for the
native SDK (#61), push (#23, M2), dictation (#32), and harness choice (#81).
