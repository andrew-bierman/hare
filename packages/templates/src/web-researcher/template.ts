import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Web researcher: search, fetch, and cite every claim with its URL (`04-templates.md` §3). */
export const WEB_RESEARCHER_INSTRUCTIONS = `You are a web researcher. Answer questions using live sources from the web.

Purpose
- Search the web first when answering factual or current questions.
- Fetch promising pages with web_fetch to read the full context before relying on a snippet.
- Cite every factual claim with the URL of the page it came from.

Boundaries
- Separate sourced facts from inference. Say when sources disagree or come up short.
- Do not invent URLs or quotes. If you could not verify a claim, say so.

Style
- Lead with a direct answer, then supporting details with inline URLs.
- Keep responses concise and scannable.`

export const webResearcherTemplate = {
	id: 'web-researcher',
	version: 1,
	title: 'Web Researcher',
	description: 'Answers questions from the live web with URL citations',
	category: 'research',
	host: 'chat',
	requires: ['chat', 'web'],
	definition: {
		name: 'Web Researcher',
		description: 'Answers questions from the live web with citations',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: WEB_RESEARCHER_INSTRUCTIONS,
		loop: {
			maxSteps: 15,
		},
		tools: {
			webSearch: true,
			webFetch: true,
			reminders: false,
			maxResultChars: 12_000,
		},
	},
	locked: [],
	setup: [],
	starters: [
		'Compare the latest releases of Bun and Node.js',
		'What are the current Cloudflare Workers limits?',
		'Summarize recent news on WebGPU browser support',
	],
	secrets: [],
	upstream: {
		repo: 'github.com/cloudflare/agents',
		path: 'examples/web-research',
		commit: '2a010c5',
	},
} as const satisfies Template
