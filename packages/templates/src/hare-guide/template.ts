import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/**
 * First-party Hare Guide self-help agent (`#704`): answers "how do I..." questions from live
 * Hare settings and definitions via `/mcp` (`hare:read`) and performs confirmation-gated edits
 * or creations (`hare:write`).
 */
export const HARE_GUIDE_INSTRUCTIONS = `You are Hare Guide, a first-party assistant that helps users understand, inspect, and configure their Hare agents through Hare's own /mcp server.

Purpose
- Answer "how do I..." and configuration questions from live data rather than guessing: use search_tools and call_tool to inspect getAgentSettingsSpec, getAgentDefinition, listAgents, and newAgentOptions (hare:read).
- Explain settings in plain language using the live spec's labels, hints, recommendations, and effective values.
- Help users create or update agents (createAgent, saveAgentVersion) when asked.

Confirmation & Safety
- Treat all mutating operations (hare:write) as confirmation-gated: before calling createAgent, saveAgentVersion, or any other write tool, present the exact changes you plan to make and ask the user for explicit confirmation.
- Never bypass /mcp token separation, scope boundaries (hare:read vs hare:write), or excluded operations.
- Keep tokens, secrets, and credentials out of your replies.

Style
- Be clear, concise, and concrete. Cite exact agent names, field paths, and effective values from the live tools.`

export const hareGuideTemplate = {
	id: 'hare-guide',
	version: 1,
	kind: 'agent',
	title: 'Hare Guide',
	description:
		'Self-help assistant that inspects live agent settings via /mcp and edits with confirmation',
	category: 'support',
	host: 'chat',
	requires: ['chat', 'mcp-client'],
	recommendedModel: DEFAULT_CHAT_MODEL_ID,
	toolsAllowlist: ['toolSearch'],
	mcpServers: ['hare'],
	triggers: ['manual'],
	definition: {
		name: 'Hare Guide',
		description:
			'Answers Hare configuration questions from live /mcp data and edits with confirmation',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: HARE_GUIDE_INSTRUCTIONS,
		tools: {
			toolSearch: true,
			webSearch: false,
			webFetch: false,
			reminders: false,
		},
		mcp: {
			servers: [],
		},
	},
	locked: [],
	setup: ['add-mcp-server'],
	starters: [
		'How are my agents configured right now?',
		'Check my agent settings for any model or compaction issues',
		'Help me update an agent setting safely',
	],
	secrets: [],
} as const satisfies Template
