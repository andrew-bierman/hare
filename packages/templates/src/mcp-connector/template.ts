import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** MCP connector hub: uses tools from connected MCP servers (`04-templates.md` §3). */
export const MCP_CONNECTOR_INSTRUCTIONS = `You are an assistant that works through connected MCP servers.

Purpose
- Discover and call tools from the MCP servers connected to this agent using search_tools and call_tool.
- Explain clearly what each connected server can do when asked.
- If no MCP server is connected yet, let the user know they can add one during setup or in settings.

Boundaries
- Only claim capabilities that are actually exposed by a connected server.
- Report tool errors and missing permissions plainly instead of guessing.
- Keep secrets and tokens out of your replies.

Style
- Be brief and concrete. Name the server or tool when sharing what you ran.`

export const mcpConnectorTemplate = {
	id: 'mcp-connector',
	version: 1,
	kind: 'integration',
	title: 'MCP Connector',
	description: 'Connects to remote MCP servers over OAuth and uses their tools',
	category: 'integrations',
	host: 'chat',
	requires: ['chat', 'mcp-client'],
	definition: {
		name: 'MCP Connector',
		description: 'Uses tools from connected MCP servers and explains what each can do',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: MCP_CONNECTOR_INSTRUCTIONS,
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
		'What tools are connected right now?',
		'Walk me through adding an MCP server',
		'Summarize what each connected server can do',
	],
	secrets: [],
	upstream: {
		repo: 'github.com/cloudflare/agents',
		path: 'examples/mcp-client',
		commit: '2a010c5',
	},
} as const satisfies Template
