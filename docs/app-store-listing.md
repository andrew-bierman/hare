# App Store Listing

Draft App Store metadata and App Review notes for Hare for iPhone, iPad and Mac
(`apps/apple`). The hosted service lives at `https://hare.biermancollective.com`; the public
privacy and support pages live at `/privacy` and `/support` on that same origin.

Everything in this file is a draft for App Store Connect. Do not put real credentials, API keys,
invite IDs, tokens or personal account details here or in review notes — share those through App
Store Connect / Resolution Center if a reviewer needs them.

## Metadata draft

Character counts follow App Store Connect limits.

| Field | Value | Notes |
| --- | --- | --- |
| App name | `Hare` | 4 / 30 |
| Subtitle | `Build and chat with AI agents` | 29 / 30 |
| Promotional text | `Create custom AI agents in minutes: pick a template, choose a model, connect tools and voice, and track live per-turn spend on iPhone, iPad, and Mac.` | 149 / 170 |
| Keywords | `assistant,voice,automation,workflows,templates,teams,tools,MCP,LLM,bot,memory,schedule` | 87 / 100, comma-separated, no spaces |
| Primary category | `Productivity` | Secondary option: `Developer Tools` |
| Support URL | `https://hare.biermancollective.com/support` | Public, no account required; links to GitHub issues for contact |
| Privacy Policy URL | `https://hare.biermancollective.com/privacy` | Public, no account required |
| Marketing URL | `https://hare.biermancollective.com` | Optional |
| Bundle ID | `com.biermancollective.hare` | From `apps/apple/README.md` |

### Description draft

Hare makes creating a custom AI agent as simple as adjusting settings. Start from a ready-made
template, choose your preferred AI model, turn on the tools you need, connect external apps, and
start talking—across iPhone, iPad, Mac, and the web.

No coding required: your agent's instructions, model, voice, tools, and approval rules live in one
clean workspace, with full version history so you can roll back any change anytime.

- **Ready-Made Templates.** Launch a personal assistant, web researcher, notes keeper, planner,
  support helper, or voice companion in seconds.
- **Flexible Model Choice.** Pick from a live catalog of leading AI models with clear per-turn
  pricing, or bring your own API keys.
- **Chat & Live Voice Calls.** Stream answers in chat or talk naturally with your agent in a live
  voice conversation.
- **Tools & Connected Apps.** Enable web search, page reading, reminders, and thread search, plus
  connect external tools with one-tap sign-in and per-tool approval controls.
- **Background Workflows & Schedules.** Automate recurring tasks, run multi-step workflows, and let
  agents delegate background work while streaming progress back to you.
- **Persistent Memory.** Agents remember helpful context and reminders across every session.
- **Transparent Spend Tracking.** See exact per-turn costs right in chat, set daily spending caps
  per agent or team, and review full usage history.
- **Built for Teams.** Share organizations with Owner, Manager, and Member roles and instant invite
  links.

Try Hare immediately with the built-in Interactive Demo—no account required. Live cloud sync
requires a Hare account; the hosted service is currently invite-only.

### Public page references

Both public pages are unauthenticated and render without signing in:

- `https://hare.biermancollective.com/privacy` — privacy policy for the hosted service and the Hare
  apps for iPhone, iPad and Mac.
- `https://hare.biermancollective.com/support` — support topics and contact via GitHub issues
  (`https://github.com/andrew-bierman/hare/issues`).

Both links appear on the sign-in page and in the site footer at
`https://hare.biermancollective.com`, and existing users can also reach them from the app's web
sign-in flow.

## App Review notes

Initial draft for the App Review Information notes field. `.github/workflows/asc-submit.yml` sends
everything under the next heading to App Store Connect, so keep comments out of it.

### Review notes text

> Hare is an AI agent chat app for iPhone, iPad and Mac.
>
> **Interactive Demo Mode (no account required):** On the Sign In screen, tap **Try Demo** to
> enter Interactive Demo Mode immediately without signing in or entering credentials. Demo Mode
> loads sample organizations, agents, activity, MCP server states, and a sample conversation thread,
> and lets you chat with a streaming stub agent and browse all tabs and settings. Tap **Exit Demo**
> in Account (on Mac: **Organization > Exit Demo** in the menu bar) to return to the Sign In screen.
>
> Live sign-in uses Sign in with Apple (native sheet) or GitHub OAuth against
> `https://hare.biermancollective.com`. The hosted service is invite-only, so a new Apple or GitHub
> account is refused until it is invited. Use **Try Demo** to review the app, or request a single-use
> invite link through Resolution Center to test live cloud sync. No credentials are embedded in this
> build.
>
> - **Account deletion:** Account > Delete Account (Mac: Settings > Account). It appears when signed
>   in to a real account; Demo Mode has no account to delete.
> - **AI data consent:** before the first chat or voice call the app names where the data goes and
>   sends nothing until you tap **Agree and Continue**. The same notice is under Account > Privacy.
> - **Reporting AI content:** long-press a reply (Mac: right-click) and choose **Report Message**.
>
> To reach the public privacy and support pages without an account:
>
> 1. Open Safari (or any browser) to `https://hare.biermancollective.com/privacy` or
>    `https://hare.biermancollective.com/support`.
> 2. Or open `https://hare.biermancollective.com`, tap **Sign in**, and follow the Privacy and
>    Support links shown on the sign-in page or the site footer.
>
> Support requests go through the support page and the public GitHub issue tracker
> (`https://github.com/andrew-bierman/hare/issues`). Billing and in-app purchases are not part of
> this build.

### What reviewers need

- Nothing for Demo Mode: tap **Try Demo** on the sign-in screen.
- For live cloud sync, an invite to the hosted service (below) and either an Apple ID (native app)
  or a GitHub account (web and native app).
- Network access to `https://hare.biermancollective.com` (and its WebSocket endpoints for chat and
  voice).
- Optional: microphone permission to try voice calls. Chat and the public legal/support pages work
  without it.
- No Apple Developer account, App Store Connect key, or API token is needed by the reviewer.

### How to get reviewer access without an account

The hosted instance checks GitHub sign-in against an allowlist while billing is built. Pick one of
these options through App Store Connect / Resolution Center, never in a public file:

1. **Allowlist a reviewer GitHub account.** Ask for the reviewer's GitHub username, add that account
   to the hosted allowlist, and tell the reviewer to choose **Continue with GitHub** on the sign-in
   page. Returning allowlisted accounts can sign in on the web and in the native app.
2. **Issue a single-use invite link.** Create an invite from the organization's Members page on the
   web and send the `https://hare.biermancollective.com/invite/<id>` link through Resolution Center.
   The link is single-use and expires after 48 hours; create it close to the review date and revoke
   it from the Members page when review finishes.

The reviewer can inspect `/privacy` and `/support` before either option — those pages do not
require an account, an invite, or any GitHub sign-in.

## Demo and invite flow

How access works today, for both the demo and the review instructions above:

- **Invite links are created by an organization Owner or Manager.** On the web app, open the
  organization's Members page and choose **Create invite link**. Each link is scoped to that
  organization, joins as a Member role, is single-use, and expires 48 hours after creation. It can
  be revoked from the same page.
- **Accepting an invite on the web.** The recipient opens
  `https://hare.biermancollective.com/invite/<invitationId>`. If not signed in, the page stores the
  invite in a short-lived cookie, starts GitHub OAuth, and returns to the invite page. After
  sign-in, **Accept invite** adds the account to the organization and opens the app.
- **Accepting an invite in the native app.** The invite link must first be accepted in a browser
  against the hosted origin; the native app then signs in with the same GitHub account and lands in
  the same organizations.
- **Hosted allowlist.** While `HARE_LAUNCHED` is not `"true"`, GitHub accounts not already on the
  allowlist and without a pending invite are refused at sign-in. Once launched, any GitHub account
  can sign up. Self-hosted instances (`HARE_MODE="self"`) skip the allowlist.
- **No shared demo credentials.** Do not create a fixed demo username/password, embed tokens in
  the app or repository, or put live invite IDs in this document. Every reviewer/demo session
  should use its own single-use invite or allowlisted GitHub account, supplied privately through
  App Store Connect / Resolution Center and revoked when done.
- **Demo script for a reviewer session.** Sign in → open an agent from the home list (or create one
  from a template) → send a chat message and watch a streamed reply → optionally start a voice call
  → open Settings to see model, tools, voice and spend → open Members to see invite management.
