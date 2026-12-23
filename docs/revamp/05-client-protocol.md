# Hare revamp 05: client protocol (agent WebSocket)

What a native client (the SwiftUI app now, Android later) speaks to a hosted chat agent. It is the protocol
`useAgentChat` uses, pinned to `agents` 0.37.1 and `@cloudflare/think` 0.26.0 with `ai` 7.1. Plan: `03-m1-plan.md`
§6b, units S0 and S2.

## Fixtures

`apps/hare-agents/test/fixtures/protocol/*.json` are recorded from real `HareChat` turns against the stub
models in `apps/hare-agents/test`, one socket per file:

| Fixture | Shows |
|---|---|
| `text` | Connect frames, a submitted message, a streamed text reply |
| `reasoning` | Reasoning parts ahead of the text |
| `tool-call` | A tool call (`search_tools`) with its input and output, then the text after it |
| `approval` | A tool call needing approval (`web_search`): `approval-requested`, `cf_agent_tool_approval` approve frame, and continuation turn |
| `error` | A turn the model fails: `error: true` with the message as the body |
| `regenerate` | A reply, then retry (`trigger: "regenerate-message"`) replacing it |
| `queue` | Two messages sent while a reply runs, both queued; one withdrawn with `cancelQueued` |
| `stop` | `cf_agent_chat_request_cancel` mid-reply; the partial reply is kept |
| `resume` | A second socket joining a reply in progress through the stream resume frames |
| `history` | `getHistoryPage` twice (newest page, then `before`), and `getMessageTimes` |
| `sub-agent` | A `wait` sub-agent call (`ask_helper`), `agent-tool-event` frames, and the returned answer |

Each file holds `frames` (`{ dir: "out" | "in", frame }` in the order they crossed) and `replies` (the
`UIMessage` each request streamed, built by the AI SDK's own `readUIMessageStream`). Random ids become
`id-NN` in order of appearance and times a fixed value; frame bodies stay JSON strings, as sent.

- **Record** after an `agents`, `think` or `ai` bump:
  `cd apps/hare-agents && RECORD_PROTOCOL_FIXTURES=1 bunx vitest run -u -t 'client protocol fixtures'`.
- **TypeScript** (every run): each scenario runs again, and fails if the agent sent a frame or chunk shape
  that no recording has, or if the AI SDK reducer no longer builds the recorded `replies` from the recorded
  frames. Timing moves frames between runs, so a run is not diffed against the file.
- **Swift** (`HareKit` `ProtocolFixtureTests`): `MessageStreamReducer` builds the same `replies` JSON from the
  same frames; every recorded part has a native row; a `ChatSession` fed a socket's frames ends with the
  thread the agent last sent.

## Connect

`wss://{hare-web origin}/agents/hare-chat/{name}?hare_token={token}`. hare-web forwards `/agents/*` to
hare-agents. The token and `name` (`{agentId}.{userId}`) come from
`POST /api/v1/orgs/{orgId}/agents/{agentId}/connect-token`; a token lives five minutes, so **every connect and
reconnect fetches a new one**. Native clients send no `Origin`.

A client that can show MCP prompts also connects with `&hare_elicitation=1`. Without such a socket the agent
cancels a server's prompt at once. The web app sends it; the native app does not yet.

## MCP prompts (elicitation)

When a server with `mcp.servers[].elicitation` on asks for input mid-call, the agent sends
`{ type: "hare_elicitations", pending }` to prompt-capable sockets, and again on every change; `pending` is the
whole waiting list. Each entry is `{ id, server, message, expiresAt }` plus `{ mode: "form", fields }` or
`{ mode: "url", url }` (`ElicitationPrompt` in `packages/definition/src/elicitation.ts`). `getElicitations` returns
the list after a reconnect; `answerElicitation [id, { action, content? }]` answers, with `action` one of
`accept`, `decline` or `cancel`, and `content` the form values. A value that does not fit its field is an error
and the prompt stays open.

On connect the agent sends, in no fixed order: `cf_agent_chat_messages` (`{ messages, connect: true }`, the
stored thread's verbatim window), `cf_agent_identity` (`{ name, agent }`; the socket is accepted),
`cf_agent_mcp_servers`, and the voice `welcome`/`status` frames (ignored by chat). When a reply is in
progress it sends `cf_agent_stream_resuming` instead of the thread.

## Client → agent

| Frame | Shape | Use |
|---|---|---|
| `cf_agent_use_chat_request` | `{ id, init: { method: "POST", body } }`, `body` a JSON string `{ messages, trigger }` | Send (`trigger: "submit-message"`, the thread the client holds plus the new user message) or retry (`"regenerate-message"`, the thread up to the last user message) |
| `cf_agent_tool_approval` | `{ toolCallId, approvalId?, approved, autoContinue? }` | Answer a tool part in `approval-requested` state (`approvalId` is `part.approval.id`); `approved: true` executes the tool and `autoContinue: true` resumes with a continuation turn |
| `cf_agent_chat_request_cancel` | `{ id }` | Stop the reply for request `id` |
| `cf_agent_stream_resume_request` | `{ requestIds? }` | After connecting: ask for a reply in progress. `requestIds` lists requests still open from an earlier socket; the agent also reports the ones that have ended |
| `cf_agent_stream_resume_ack` | `{ id }` | Answer `cf_agent_stream_resuming`; the agent then replays the stream |
| `rpc` | `{ id, method, args }` | Callables, below |

## Agent → client

| Frame | Shape | Meaning |
|---|---|---|
| `cf_agent_use_chat_response` | `{ id, body, done, seq?, error?, outcome?, replay?, replayComplete?, messageIds? }` | One AI SDK `UIMessageChunk` as a JSON string in `body` (empty on the closing frame). `done: true` ends the request with `outcome` `completed`, `aborted` or `error`; with `error: true` the body is the error text, not a chunk. `replay: true` frames re-send a stream from `seq` 0 on resume, then `replayComplete: true` |
| `cf_agent_chat_messages` | `{ messages, queuedMessageIds?, connect? }` | The stored thread, replacing the client's. Not sent on connect while a reply streams with nothing queued; page it with `getHistoryPage` then. `queuedMessageIds` lists messages waiting behind the reply in progress; absent means none |
| `cf_agent_stream_resuming` | `{ id }` | A reply is in progress; ack it to receive it |
| `cf_agent_stream_resume_none`, `cf_agent_stream_pending` | `{}` | No reply in progress; one accepted but not started |
| `rpc` | `{ id, success, result?, error?, done }` | A callable's answer; only `done: true` frames are final |
| `agent-tool-event` | `{ type: "agent-tool-event", runId, event }` | Lifecycle and progress updates for a sub-agent run (`started`, `chunk`, `progress`, `completed`, `error`, `aborted`, `interrupted`). Ephemeral progress uses `data-agent-progress` parts (`phase`, `message`, `fraction`). |

A request withdrawn with `cancelQueued` never gets a response frame; the client drops it itself.

## Callables (`rpc`)

| Method | Args | Result |
|---|---|---|
| `getHistoryPage` | `[{ before?, limit? }]` | `{ messages, nextBefore }`, messages newest first; page again with `before: nextBefore` until it is null |
| `getMessageTimes` | `[ids]` | `{ [id]: epochMs }` |
| `cancelQueued` | `[messageId]` | `true` when the queued message was withdrawn, `false` once its turn started |
| `stopReply` | `[]` | Stops the reply in progress (the web chat's stop; the app sends the cancel frame) |
| `getSettings`, `getTurns`, `getMemory`, `setMemory`, `searchHistory` | | As in `apps/hare-agents/src/hare-chat.ts` |

## Messages and parts

Messages are AI SDK `UIMessage`s (`{ id, role, metadata?, parts }`). Clients reduce chunks to parts the way
`processUIMessageStream` does (`ai` 7.1): `start` sets the message id, `start-step` adds a `step-start` part,
`text-*`/`reasoning-*` build `text`/`reasoning` parts with `state` `streaming` then `done`, `tool-*` build
`tool-{name}` (or `dynamic-tool`) parts through `input-streaming`, `input-available`, `approval-requested`,
`approval-responded`, `output-available`, `output-denied`, or `output-error`, and `data-*` chunks add or replace typed custom data parts by `id`. Hare's own notices are
`data-*` parts. **Unknown chunks are ignored and unknown parts are kept and shown with their raw JSON, never
dropped.** A message whose id starts with `compaction_` is a compaction summary standing in for older
messages, which `getHistoryPage` serves.

**Native (Swift) todo:** render `approval-requested` tool parts with Approve / Deny actions that send the
`cf_agent_tool_approval` frame (`toolCallId`, `approvalId: part.approval.id`, `approved`, `autoContinue: true`),
and show accepted/denied outcomes for `approval-responded`, `output-denied`, and approved `output-available` parts.
Also decode `agent-tool-event` frames and `data-agent-progress` parts to render sub-agent running state, progress
(phase/message/fraction), and terminal outcome (summary, error, or interrupted reason) inside tool rows.
