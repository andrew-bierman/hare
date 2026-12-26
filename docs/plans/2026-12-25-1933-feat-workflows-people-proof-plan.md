---
title: "Hare: Workflows You Can See, Control Over People and Agents, and Proof - Plan"
type: feat
date: 2026-12-25
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Hare: Workflows You Can See, Control Over People and Agents, and Proof - Plan

## Goal Capsule

- **Objective:** A person can build a multi-step workflow in the web app, run it, watch each step and approve or stop it, and an owner can manage members and pause an agent.
- **Means:** Put a web UI on the workflow, member and agent-status rules the server already enforces (KTD1, KTD3, KTD4); prove each in a browser (KTD5).
- **Authority hierarchy:** Requirements R1-R16 win on behavior, KTD1-KTD8 on mechanism. Units carry only local deltas.
- **Stop conditions:** Stop and report if a unit needs a D1 migration, a production secret, a deploy, signing, or an App Store Connect change, or if a change would drop a stored workflow, run or membership.
- **Execution profile:** Four PRs. PR1, PR2 and PR3 are a stack. PR4 is Apple only, on PR1.
- **Finisher:** `ce-work` implements, runs `ce-code-review`, and leaves every PR open, reviewed and green for the owner's yes. It merges nothing. A push to `main` deploys both Workers to production through Cloudflare Workers Builds; one that touches `packages/data/migrations/**` also migrates the production database; one that touches `apps/hare-apple/**` also uploads iOS and macOS builds to TestFlight.

---

## Product Contract

### Summary

Durable workflows shipped with no screen to write, start, watch or approve one.
Members can be invited but not promoted or removed from any page, and no operation can pause an agent.
This plan adds those screens, makes failed loads recoverable, and tests automations, approvals and connected apps in a browser.

### Problem Frame

Everything below was read at `7cc6a3d`, the head of `main`.

- **Workflows.** `packages/core/src/workflows.ts` has start, list, get, cancel and approve operations. `apps/hare-web/src` shows only their names, in the schedule picker and webhook text. `SETTINGS_TABS` lists a `workflows` field that no control edits. An approval step waits until it times out and nobody is told: `notifyUser` is called only after chat turns.
- **People.** `apps/hare-web/src/routes/_app/members.tsx` shows a role badge and no action. Better Auth's role, remove and leave endpoints work and are guarded.
- **Agents.** Chat, runs, webhooks, workflows and connect tokens all check `agents.status`, but no operation writes it.
- **Errors.** Agents, Members, Usage, Connected apps and Admin show "Could not load" with no retry. A refused clipboard makes Copy invite fail silently.
- **Proof.** The suite is real: two Workers, local D1, stub models. With no `WEBHOOK_KEK` in its config it cannot even create a webhook: that answers 400. No browser test approves a tool call, fires a schedule or completes a connected app's sign-in. One test is `fixme` for a real focus bug.
- **CI.** `ci.yml` runs only on PRs whose base is `main` or `master`, so stacked PRs get no checks. The watch, TV and CarPlay job is not in `Test Status`, the one required check.

Confirmed by running the E2E server at this SHA: a workflow with an approval completes offline in under a second; with a test key in both Workers, a signed event answers 202 and starts a run; a removed member lands back in their own organization.

### Requirements

**Workflows**

- R1. An owner or manager can add, edit, reorder and delete workflows and their agent, approval and wait steps in agent settings. Changes take effect with the normal Save, and workflows saved through the API survive an unrelated save.
- R2. A mistake is shown on the control that caused it, and a failed save opens and focuses that control.
- R3. Any member of the organization can start a workflow with an input, and see their own runs ("Your runs", as the server stores them) with trigger, status, cost and time.
- R4. A run shows every step with its status, result or error, and updates without a reload while it is active.
- R5. A person can approve or reject a waiting step, with an optional reason, and can cancel an active run after a confirmation.
- R6. When a step starts waiting for approval, the member who owns the run gets one push notification that opens that run, if they turned notifications on.

**People and agents**

- R7. An owner or manager can change a member's role between Manager and Member and remove a member, within the server's rules.
- R8. A person can leave an organization and then sees their next one. The only owner is told why they cannot.
- R9. An owner or manager can pause and resume an agent. A paused agent starts no chat, run, schedule, webhook or workflow, and its screens say it is paused.

**Recovery and polish**

- R10. Every "Could not load" state has a working "Try again", and a failed copy shows the text to copy by hand.
- R11. Closing a sheet or dialog returns focus to the control that opened it.

**Proof and platforms**

- R12. Browser tests cover a signed webhook, a tool approval both ways, a schedule that fires, and a connected app from registration to revocation.
- R13. Every PR in a stack runs the same checks, and a broken watch, TV or CarPlay build fails `Test Status`.
- R14. `CLAUDE.md` and `docs/ROADMAP.md` describe the packages, commands and features that exist.
- R15. The existing Apple UI tests run on iPhone, iPad and Mac.
- R16. The iOS app contains the watch app, and the TV app has a layered icon.

### Key Decisions

- **Workflows get a step list, not a canvas (planner's proposal).** A list works on a phone, by keyboard and with a screen reader. Governs R1, R4.
- **Pausing reuses the unused agent status (planner's proposal).** People see "Paused"; the API keeps `suspended`. Governs R9.
- **Rescue the intent of #489, not its branch.** It conflicts, its three Apple jobs failed, and `main` has a larger `HareUITests` target. Only the iPad and Mac runs are missing. Governs R15.

### Key Flows

- F1. Build and approve (R1, R3, R4, R5)
  - **Steps:** The owner opens Automations, adds the "Draft, approve, send" starter, edits it and saves; opens Workflows from the chat header; runs it with an input; sees the draft; approves; sees the last step finish.

### Acceptance Examples

- AE1. Covers R1. Given steps `draft` and `send`, where `send` uses `{{steps.draft.text}}`, renaming `draft` to `outline` updates `needs`, `when` and the template in `send`.
- AE2. Covers R2. Given a step that uses `{{steps.x.text}}` and no step `x`, Save is refused, the Automations tab and that step open, and its prompt has focus with the message.
- AE3. Covers R5. Given an approval already answered in another tab, answering here shows the server's message and then the current state.
- AE4. Covers R9. Given a paused agent, its chat shows "This agent is paused" with Resume for a manager and no button for a member, and a signed webhook starts nothing.
- AE5. Covers R7. A manager sees no role or remove control on an owner's row.

### Scope Boundaries

- #498 owns `db-migrate.yml`, `scripts/db/**`, `scripts/check-pending-migrations.*`, `docs/deployment.md`, `docs/development.md` and `docs/self-hosting.md`. Touch none of them, and add no migration.
- #494 is a design note. Leave it. #489 stays open; say in PR4 that it replaces #489.
- CarPlay entitlement, store records and any upload.
- Deleting agents, sharing runs between members, workflows in the Apple apps, splitting `hare-chat.ts`.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **The editor edits `definition.workflows` in the existing TanStack form.** `AgentWorkflowDefinition` stays the only validator. `validateAgentDefinition` already maps issues to names such as `workflows[0].steps[1].prompt`, so each control uses that exact name.
- KTD2. **Split `agent-settings.tsx` first, as a move only.** Sections of its 2,750 lines move to `components/agent-settings/`, one component keeps the form, and existing tests pass with only import paths changed.
- KTD3. **Runs live at `/workflows/$agentId`, with the open run in `?run=`.** The page calls the existing `/api/v1` operations, polls every 2 seconds only while a shown run is active, and sends one idempotency key per Run form so a double press starts one run.
- KTD4. **Members go through Better Auth's client; pausing is a new core operation.** Role, remove and leave have tested guards and hooks there. Pausing is `setAgentPaused` in `@hare/core` with `AGENT_ADMIN_ROLES`, so the API and MCP get it too.
- KTD5. **E2E drives the shipped UI against the real local Workers.** Only model providers are stubbed. The API may prepare data, but the step under test happens in the page. `mcpUrlProblem` refuses local hosts, so outside MCP servers stay in `mcp-connections.test.ts`; keep that guard.
- KTD6. **Notify where the step begins to wait.** `MemberWorkflowRuns.begin` can be replayed, so send only on the change to `waiting`, after the row is stored, and never let a push failure fail the step.
- KTD7. **Stacked PRs are based on the branch before them.** U3 removes the base filter from `ci.yml`, so checks run on them. Put the merge order in each PR body.
- KTD8. **The watch app is embedded only for iOS.** The `Hare` target also builds for macOS, so the dependency and the Embed Watch Content phase need an iOS platform filter.

### Assumptions

- The Playwright pool (`POOL_SIZE` in `e2e/seed.ts`) must grow with new tests that claim members.
- `AGENTS.md` asks for commit authority and `bd` tracking. This plan is the authority to commit, push and open PRs. Use `bd` if installed; do not sync its database.

### Risks & Dependencies

| Risk | Mitigation |
| --- | --- |
| A schedule test waits at least a minute | One test, desktop only, with its own timeout |
| Renaming a workflow that a schedule names | Warn that the schedule will fail; active runs use a snapshot |
| Mac UI tests may need a signed runner app | Try ad hoc signing (`CODE_SIGN_IDENTITY=-`); #489's Mac job used `CODE_SIGNING_ALLOWED=NO` and failed |

### Sources

- `docs/development.md`, `docs/ROADMAP.md`, `apps/hare-apple/AGENTS.md`, and `apps/hare-agents/test/stub.ts` for the `echo:` and `call:<tool>:<json>` prompts.

### Open Questions

None blocks the work.

- Deferred: who may pause an agent. Default: owners and managers.
- Deferred: agents cannot be deleted anywhere. Default: leave that out.
- Deferred: whether to ship the watch and TV apps. Default: build and test them in PR4; merging it is the owner's choice.

---

## Implementation Units

### PR1: Prove automations and make checks count

Waits on: nothing.

### U1. Webhook and schedule journeys

- **Goal:** A broken automation fails a browser test.
- **Requirements:** R12
- **Dependencies:** none
- **Files:** `apps/hare-web/vite.config.ts`, `apps/hare-agents/test/wrangler.e2e.jsonc`, new `apps/hare-web/e2e/automations.e2e.ts`, `apps/hare-web/e2e/seed.ts`
- **Approach:** Give both E2E Workers the same public test `WEBHOOK_KEK`. Sign events with the secret the page shows once.
- **Test scenarios:**
  - Create the endpoint in Automations and send a signed event: 202, "Accepted" shows, the reply is in the main thread, and Home lists a webhook run.
  - A wrong signature shows "Rejected"; a repeated event id makes one run; after Rotate only the new secret works.
  - A one-minute schedule (minimum interval set to 1) runs, and Home lists it.
- **Verification:** Removing the test key fails this file. Each test passes three times in a row.

### U2. Approval and connected-app journeys

- **Goal:** Consent controls are proved in the page.
- **Requirements:** R12
- **Dependencies:** none
- **Files:** new `apps/hare-web/e2e/approvals.e2e.ts`, new `apps/hare-web/e2e/connected-apps.e2e.ts`
- **Approach:** Per KTD5. Set web search to Ask and tool search off, then send `call:web_search:{"query":"hare"}`. Register a public client signed out, as `registerMcpClient` in `test/mcp.test.ts` does, and catch the redirect on a local listener.
- **Test scenarios:**
  - Approve runs the tool once and shows its result; Deny shows it was denied; a reload keeps the question.
  - Allow on the consent page, exchange the code, call a read tool at `/mcp`, then revoke in Connected apps: the same token is refused.
  - Deny returns an error to the client. A non-admin cannot allow `hare:admin`.
- **Verification:** The consent page runs with a registered client, not a made-up id.

### U3. Honest CI and agent guidance

- **Goal:** Every PR is checked, and agents read true instructions.
- **Requirements:** R13, R14
- **Dependencies:** none
- **Files:** `.github/workflows/ci.yml`, `CLAUDE.md`, `docs/ROADMAP.md`
- **Approach:** Drop the `branches` filter under `pull_request`. Gate `apple-platforms` on `changes` exactly as `ios-e2e` is, and add it to `test-notify` with the same rule for a skip. Rewrite `CLAUDE.md` as a short file that points to `docs/development.md` and keeps the conventions still in use: it describes `packages/agent`, `apps/web`, Biome and deploy scripts that no longer exist. Fix the roadmap's "Next".
- **Test scenarios:** `actionlint` passes; PR2's checks prove the stacked run; `test-notify` needs `apple-platforms`.
- **Verification:** Every path and command in `CLAUDE.md` exists; its managed Beads block is unchanged.

### PR2: Workflows in the web app

Waits on: PR1, as its base branch.

### U4. Split agent settings

- **Goal:** Sections can change separately.
- **Requirements:** R1
- **Dependencies:** U1
- **Files:** `apps/hare-web/src/components/agent-settings.tsx`, new `apps/hare-web/src/components/agent-settings/*.tsx`, importing tests
- **Approach:** Per KTD2. One commit that only moves code.
- **Test scenarios:** Existing `agent-settings`, `voice-keyterms`, `elicitation-ui`, `settings.e2e` and `unsaved-edits.e2e` tests pass with assertions untouched.
- **Verification:** No file in the folder is over 700 lines.

### U5. Workflow editor

- **Goal:** F1's first half works.
- **Requirements:** R1, R2
- **Dependencies:** U4
- **Files:** new `components/agent-settings/workflows-section.tsx`, new `src/lib/workflow-edit.ts`, `settings-groups.tsx`, new `test/workflow-edit.test.ts`, new `e2e/workflows.e2e.ts`
- **Approach:** Per KTD1. Each workflow is a card with name, "Start from the webhook" and an ordered step list. A step shows its type, text and "Runs after"; every other option sits under Advanced. Offer Blank and "Draft, approve, send" as starters. Pure functions in `workflow-edit.ts` add, move, rename and remove steps and repair references.
- **Test scenarios:**
  - AE1 and AE2; removing a step drops it from later `needs` and flags templates that used it.
  - A workflow with every option set, saved through the API, is unchanged after an unrelated save.
  - A second webhook workflow shows the server's rule on its switch; Add is disabled at 10 workflows and 20 steps.
- **Verification:** `problemNames` never holds a `workflows` name with no control on screen.

### U6. Runs page

- **Goal:** F1's second half and AE3 work.
- **Requirements:** R3, R4, R5
- **Dependencies:** U5
- **Files:** new `src/routes/_app/workflows/$agentId.tsx`, new `src/components/workflow-runs.tsx`, new `src/lib/workflow-runs.ts`, `src/routes/_app/chat/$agentId.tsx`, `app-sidebar.tsx`, `e2e/{workflows,a11y,layout}.e2e.ts`
- **Approach:** Per KTD3. Link from the chat header and the Automations tab when the agent has a workflow. Runs sit beside the open run on wide screens and above it on a phone. Results render as chat Markdown does. A waiting approval comes first.
- **Test scenarios:**
  - F1 end to end with `echo:` prompts, checking step text and cost, and once by keyboard only at 390 px.
  - Reject with a reason; cancel a waiting run after confirming; a failed step shows its error.
  - AE3 with two pages; reload keeps `?run=`; an unknown run id shows a clear empty state.
  - With five active runs, the sixth shows the server's limit message and keeps the typed input.
- **Verification:** With no active run, the page stops polling.

### U7. Approval notifications

- **Goal:** A waiting approval is noticed when no tab is open.
- **Requirements:** R6
- **Dependencies:** U6
- **Files:** `apps/hare-agents/src/workflows/member-runs.ts`, `apps/hare-agents/src/hare-chat.ts`, `apps/hare-agents/test/workflows.test.ts`
- **Approach:** Per KTD6. Reuse the bounded delivery in `#notifyPush` by giving it a title, preview and URL. Title: `Approval needed: {workflow}`. URL: `/workflows/{agentId}?run={runId}`. The approval message is preview text.
- **Test scenarios:** One push for a waiting approval; none on replay or for a sleep step; a push service error leaves the step waiting; previews off sends no message text.
- **Verification:** Existing push tests pass.

### PR3: People, pause and recovery

Waits on: PR2, as its base branch.

### U8. Manage members

- **Goal:** Membership is managed on the Members page.
- **Requirements:** R7, R8
- **Dependencies:** U3
- **Files:** `src/routes/_app/members.tsx`, `src/lib/member-queries.ts`, `src/components/org-switcher.tsx`, `test/members.test.ts`, `e2e/members.e2e.ts`
- **Approach:** Per KTD4. One actions menu per row, with confirmations that name the person. Offer nothing the server would refuse. Share `useShowActiveOrg` so leaving moves the app at once.
- **Test scenarios:**
  - The owner promotes a member, who can now create an invite; then removes them, and their next page load shows their own organization.
  - AE5; a member sees only Leave; the only owner sees why Leave is unavailable.
- **Verification:** The existing role test keeps its API refusals.

### U9. Pause an agent

- **Goal:** AE4 holds.
- **Requirements:** R9
- **Dependencies:** U4
- **Files:** `packages/core/src/{agents,api,registry}.ts`, `packages/core/test/`, `_app/{settings,chat}/$agentId.tsx`, `agents-page.tsx`, `e2e/agents.e2e.ts`
- **Approach:** Per KTD4. Add `PUT /orgs/:orgId/agents/:agentId/paused`. Show "paused" for agents; organizations keep "suspended". The confirmation says that workflow runs in progress will fail at their next agent step.
- **Test scenarios:** AE4; a member calling the operation gets 403 and another organization gets 404; resuming restores chat with history; a paused agent refuses `runAgent` and a workflow start too.
- **Verification:** OpenAPI gains only the new route, and the Swift contract tests pass.

### U10. Retry, copy and focus

- **Goal:** No screen is a dead end.
- **Requirements:** R10, R11
- **Dependencies:** U8
- **Files:** new `src/components/load-error.tsx`, `agents-page.tsx`, `_app/{members,usage,connected-apps,admin}.tsx`, `_app/chat/$agentId.tsx`, `ui/sidebar.tsx`, `e2e/shell.e2e.ts`, new `e2e/recovery.e2e.ts`
- **Approach:** One `LoadError` with title, message and Try again, used by all seven states. Return focus from sheets that have no Radix trigger through `onCloseAutoFocus`.
- **Test scenarios:** On each page the first load answers 500, then Try again shows the data; a refused clipboard shows the invite link in a field; the `fixme` focus test passes on both projects.
- **Verification:** `test.fixme` appears nowhere in `e2e/`.

### PR4: Apple platforms

Waits on: PR1, as its base branch. Merging it uploads iOS and macOS builds.

### U11. iPad and Mac UI tests

- **Goal:** The split-view layout is tested.
- **Requirements:** R15
- **Dependencies:** U3
- **Files:** `.github/workflows/ci.yml`, `apps/hare-apple/HareUITests/*.swift`, `apps/hare-apple/README.md`
- **Approach:** Turn `ios-e2e` into a matrix of iPhone, iPad and Mac with `fail-fast: false`. Keep the job id, so `Test Status` depends on all three. Fix real layout failures in the app.
- **Test scenarios:** `testSplitViewSidebarSelectsAgentAndHome` runs on iPad and Mac; chat and agent settings pass on all three.
- **Verification:** The PR lists tests run and skipped per platform; none is skipped on all three.

### U12. Watch embed and TV icon

- **Goal:** Both companion apps are ready to ship.
- **Requirements:** R16
- **Dependencies:** U11
- **Files:** `Hare.xcodeproj/project.pbxproj`, new `HareTV/Assets.xcassets`, new `scripts/check-watch-embedded.sh`, `.github/workflows/ci.yml`, `apps/hare-apple/README.md`
- **Approach:** Per KTD8. Build the TV icon as a layered image stack plus top shelf images, from the existing icon art.
- **Test scenarios:** The iOS simulator build contains `Watch/HareWatch.app` with the matching companion id and version; the Mac build has no watch app; HareTV builds with no icon warnings; `check-carplay-off.sh` still passes.
- **Verification:** The README says what is ready and what the owner still does.

---

## Verification Contract

| Check | Command | Where |
| --- | --- | --- |
| Types, lint, format, unit | `bun run check` | Linux |
| Client bundle | `bun run --cwd apps/hare-web build && bun run check:client-bundle` | Linux |
| Browser E2E | `cd apps/hare-web && bunx playwright install chromium && bunx playwright test` | Linux |
| Apple | jobs `ios-e2e` and `apple-platforms` | hosted macOS CI |
| No migration | `git diff --name-only origin/main... -- packages/data/migrations` prints nothing | anywhere |

Use the Bun version pinned in `package.json` and the Node version in `.nvmrc`.
E2E needs `apps/hare-web/.dev.vars` with throwaway values, as CI's "Write .dev.vars" step makes. Never commit it.
A skipped job is not evidence. Record the tested SHA in each PR.

### Polish checklist

- Each new screen at 390, 768 and 1440 wide, light and dark, with no overflow or covered controls.
- Each new screen has loading, empty, error, read-only and no-credit states.
- Status is never shown by color alone, and step changes are announced politely.
- Long results and unbroken text wrap inside their card.
- New routes have no serious axe issue.
- Every destructive action confirms and names its target.

## Definition of Done

- R1-R16 are met, and each acceptance example has a named automated test.
- Four PRs are open with green checks and a `ce-code-review` with no unresolved P0-P2 finding. The builder merged none.
- No test is skipped, weakened or deleted, and no secret, migration or deploy setting changed.
- Abandoned attempts and debug output are gone.
- The final report gives the merge order, what each merge ships, and the owner's steps: merging, the CarPlay entitlement, store records, closing #489.
