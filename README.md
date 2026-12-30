<p align="center">
  <img src="docs/assets/logo.svg" width="96" alt="" />
</p>

<h1 align="center">Hare</h1>

<p align="center">Create custom AI agents without writing code—choose a model, connect tools and voice, automate workflows, and chat across the web, iPhone, iPad, and Mac.</p>

<p align="center">
  <a href="https://github.com/andrew-bierman/hare/actions/workflows/ci.yml"><img src="https://github.com/andrew-bierman/hare/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-18181b" alt="License: AGPL-3.0" /></a>
</p>

<p align="center">
  <a href="https://hare.biermancollective.com">Hosted app</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/ROADMAP.md">Roadmap</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.webp" />
  <img src="docs/assets/hero-light.webp" width="100%" alt="The Hare landing page" />
</picture>

## What it is

Hare turns an agent into a settings page. Pick a template, choose a model from a live catalog, switch on the tools you want, connect MCP servers, and start chatting. There is no code to write or deploy per agent.

Every setting shows the value that is actually used, and every turn shows what it cost. Agents run on [Cloudflare's Agents SDK](https://developers.cloudflare.com/agents/), so an idle agent costs nothing.

## Features

- **Agents as config.** Instructions, model, tools, voice and approval rules live in one versioned definition. Every save is a new version you can go back to.
- **Templates.** Start from an assistant, web researcher, notes keeper, planner, support agent, MCP connector or voice assistant.
- **Live model catalog.** Models, reasoning effort and prices come from Cloudflare's catalog, not a hardcoded list.
- **Tools and MCP.** Built-in web search, web fetch, reminders and history search, plus any remote MCP server with OAuth. Choose per tool whether the agent asks first.
- **Voice.** Talk to an agent in a live call on web or native.
- **Sub-agents.** An agent starts copies of itself for parallel tasks, in the background, with progress streamed back. Other agents in your org can be added as specialists.
- **Spend you can see.** Per-turn cost in the chat, daily caps per agent and per org, and an append-only ledger behind it.
- **Command line.** Run agents and workflows from scripts with the [`hare` CLI](docs/cli.md).
- **Teams.** Organizations with Owner, Manager and Member roles, and invite links.

<p align="center">
  <img src="docs/assets/ios-home.webp" height="420" alt="Hare on iPhone: home with balance and agents" />
  &nbsp;
  <img src="docs/assets/ipad-agents.webp" height="420" alt="Hare on iPad: sidebar and agents list" />
</p>

## Quick start

### Hosted

Sign in at [hare.biermancollective.com](https://hare.biermancollective.com). Access is invite-only while billing is built.

### Self-host

Hare runs in your own Cloudflare account with GitHub or email sign-in, and nothing hosted-only is required. Fork the repo, then follow [docs/self-hosting.md](docs/self-hosting.md).

### Develop

```sh
bun install
bun run dev
```

Requires [Bun](https://bun.sh/). See [docs/development.md](docs/development.md) for tests, migrations and deploys.

## How it works

Two Workers and a native client:

- **`hare-web`** is a TanStack Start app: the UI, sign-in, organizations and the `/api/v1` API.
- **`hare-agents`** hosts each agent as a Durable Object, built on `Think` and `agents/voice`. It reads the current definition on every turn and checks spend caps before running.
- **`apps/apple`** is a SwiftUI app for iOS, iPadOS and macOS that talks to the same API.
- **D1** stores agents, auth, the model catalog and the ledger. **AI Gateway** and **Workers AI** serve the models.

```mermaid
flowchart LR
  Web["Browser"] --> HareWeb
  Apple["iPhone / iPad / Mac"] --> HareWeb
  Apple -- "WebSocket" --> HareAgents

  subgraph CF["Cloudflare"]
    HareWeb["hare-web"]
    HareAgents["hare-agents<br/>(Durable Objects)"]
    D1[("D1")]
    AIG["AI Gateway"]
    WAI["Workers AI"]

    HareWeb -- "service binding" --> HareAgents
    HareWeb --> D1
    HareAgents --> D1
    HareAgents --> AIG --> WAI
  end
```

## Docs

| | |
| --- | --- |
| [Architecture](docs/revamp/02-architecture.md) | How the pieces fit and why |
| [Self-hosting](docs/self-hosting.md) | Run Hare in your own Cloudflare account |
| [Development](docs/development.md) | Local setup, tests, migrations and deploys |
| [Roadmap](docs/ROADMAP.md) | What has shipped and what is next |

## License

[AGPL-3.0-or-later](LICENSE). If you run a modified Hare as a service, you share your changes under the same license.
