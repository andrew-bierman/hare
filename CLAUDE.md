# Hare Development Guide

Hare is a hosted AI agent platform on Cloudflare Workers and Durable Objects, with a web app and native
Apple apps. Read [`docs/development.md`](docs/development.md) first: it has the commands, the local
URLs, how deploys work and what each package holds. More detail:

- [`AGENTS.md`](AGENTS.md): rules for every agent, and non-interactive shell use
- [`apps/apple/AGENTS.md`](apps/apple/AGENTS.md): read before changing any SwiftUI view
- [`docs/ROADMAP.md`](docs/ROADMAP.md): what has shipped and what is next
- [`docs/revamp/`](docs/revamp/): the design behind the current architecture
- [`docs/mcp.md`](docs/mcp.md): the MCP server and its scopes

## Before you push

```sh
bun run check        # typecheck, lint, format check and Vitest, as CI runs them
bun run check:fix    # apply lint and format fixes
bun run test <path>  # one test file; never `bun test`, which is Bun's own runner
bun run test:e2e     # Playwright, in apps/web/e2e
bun run db:check     # after a change to the Drizzle schema
```

Use the Bun version pinned in `package.json` and the Node version in `.nvmrc`. The E2E run needs
`apps/web/.dev.vars`; copy `apps/web/.dev.vars.example` and set `BETTER_AUTH_URL` to
`http://localhost:5173`.

Merging to `main` deploys both Workers to production. Never run `wrangler deploy` or a remote migration
from a shell.

## Conventions

- **Operations first.** Anything a person can do is an operation in `packages/core/src`, listed in
  `registry.ts` and routed in `api.ts`, so the web app, the API and MCP share it. Do not add
  `createServerFn`.
- **One schema.** The agent definition lives in `packages/definition`. Its Zod schema is the only
  validator; the settings screens show its messages.
- **Import boundaries.** `packages/*` never imports from `apps/*`, the two Workers never import each
  other, and browser code imports `@hare/kit/browser`, not `@hare/kit`. Lint enforces
  this, except that it checks the last rule only in `src/components`.
- **Model ids come from the live catalog.** Lint refuses a hardcoded one.
- **Database.** Typed Drizzle queries only. Generate migrations with `bun run db:generate`; never edit one
  that has merged.
- **Style.** `bun fmt` and `bun lint`, set up in `bunfig.toml`: tabs, single quotes, no semicolons, 100
  columns. Inline lint suppressions are ignored.
- **Function parameters.** Past one or two obvious arguments, take a single options object.
- **Clean refactors.** Replace things fully and update every call site in the same PR. No compatibility
  shims, unused exports or `// removed` comments.
- **State.** TanStack Query for server state, TanStack Form for the settings form, React state for the rest.
- **UI.** shadcn/ui from `apps/web/src/components/ui`, with `cn()` for conditional classes.

## Tests

- Vitest runs inside `workerd`. Tests sit in `apps/*/test`, `packages/*/test` or beside the source as
  `*.test.ts`.
- Component layout runs in real Chromium: `bun run --cwd apps/web test:components`. Every file in
  `apps/web/src/components` needs a fixture in `apps/web/test/components/fixtures`, or a reason in
  `exclusions.ts`. Fix a new overflow; `known-failures.ts` only shrinks.
- Playwright drives the real web app against both Workers and a local D1. Only outside
  services are stubbed, in [`apps/agents/test/worker.ts`](apps/agents/test/worker.ts): models,
  speech, web search and the browser. [`stub.ts`](apps/agents/test/stub.ts) lists the prompts the stub
  model understands, such as `echo:` and `call:<tool>:<json>`.
- E2E tests claim a fresh member from the pool in `apps/web/e2e/seed.ts`. Raise `POOL_SIZE` when a
  run uses it up.
- Mock at the edges only, and never skip or weaken a test to get a green run.

## Commits

Gitmoji, then an imperative subject: `✨ Add ...`, `🐛 Fix ...`, `♻️ Move ...`, `📝 Document ...`,
`✅ Cover ...`, `🔧 Configure ...`. One change per commit.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->
