# Hare revamp 07: `tools.sandbox` readiness

**Status: not ready. No setting ships yet.** This records why, and what has to be true before one does. Audited
against `@cloudflare/think` 0.26.0 and `agents` 0.37.1.

## Why there is no toggle

- `createSandboxTools` (`@cloudflare/think/tools/sandbox`) ignores its arguments, logs a warning and returns `{}`.
  A `tools.sandbox` switch wired to it would do nothing.
- `agents/harness/container` is not a substitute. It runs a coding-agent CLI (Claude Code, Codex) in a container
  and has no public exec or file API. It fits T14's `harness` field instead. Its containers also have internet
  access by default.
- `tools` is a strict object. Once definitions are saved with a new key, an older deployment rejects them, so
  adding the field early makes rollback harder.

## Gates

All of these come before the field is added to `AgentDefinitionV1`.

| # | Gate | Today |
|---|---|---|
| 1 | Something executes: a container binding with an exec and file API | `apps/hare-agents/wrangler.jsonc` has no container |
| 2 | The setting appears only where the binding exists | `tools.browser` shows the runtime half: `HareChat` leaves the tool out when its bindings are missing. Its setting still shows, and save and import don't check. `liveCapabilities()` filters templates only |
| 3 | Tool names are distinct and mapped to an approval group | `exec`, `read` and `write` belong to `workspace`. `approvalFor` returns `always` for an unmapped tool, so a missed mapping would run code **without asking** |
| 4 | Time, output and concurrency are bounded, and stopping a turn kills the process | Undecided |
| 5 | No network by default; an allowlist opens it | 02 §4 decides this for Dynamic Workers, not containers |
| 6 | Runs are metered as `sandbox_sec`, including failed, aborted and timed-out ones | Named in 02; no meter or price exists |
| 7 | Containers are isolated per thread and removed with the thread or agent | Undecided |

## Proposed shape

For when the gates pass. Not implemented.

```ts
tools: {
	sandbox: z.boolean().default(false),
	approval: { sandbox: z.enum(BUILTIN_APPROVAL_MODES).default('ask') },
}
```

- Tools are `sandbox_exec`, `sandbox_read` and `sandbox_write`, all in `toolGroupFor` and `CATALOG_TOOL_NAMES`.
- Off by default, and `ask` when switched on, as `workspace` is.
- hare-agents reports whether the binding exists. That answer filters the settings spec **and** the separate
  `TOOL_GROUPS` list in `agent-settings.tsx`, is enforced on save, and is checked again when a turn builds its tools.
- Compare raw `ctx.container` with the container backend of `@cloudflare/computer` before choosing one.

## Order of work

1. Decide gates 4, 5 and 7, and the price for 6.
2. Extend the capability gate (2) to settings, save and import, which `tools.browser` and `tools.codeExecution` can
   share.
3. Add the binding, tools and metering behind it.
4. Add the definition field and controls last.

## Tests that hold this line

- `apps/hare-agents/test/sandbox-upstream.test.ts` fails when an SDK upgrade makes `createSandboxTools` real.
- `packages/definition/src/sandbox-readiness.test.ts` fails if the field, a control or the `containers` capability
  appears early.
- `scripts/parity-summary.test.ts` keeps the parity row `planned`.
