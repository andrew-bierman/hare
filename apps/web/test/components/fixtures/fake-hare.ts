// Stands in for the agent socket: `runs.test.tsx` mocks `useHareAgent` to return this.
import type { McpServerStatus } from '@hare/definition'
import {
	ISO_DATE,
	LONG_NAME,
	LONG_SENTENCE,
	LONG_TOOL,
	LONG_URL,
	many,
	SPACED_NAME,
} from '../hostile'

const at = Date.parse(ISO_DATE)

/** The longest MCP server name the definition takes. */
export const SLUG = 'enterprise-analytics-diagnostics'

const server = (index: number, state: McpServerStatus['state']) => ({
	name: index === 3 ? SLUG : `${SLUG.slice(0, 31)}${index}`,
	url: LONG_URL,
	state,
	authUrl: state === 'authenticating' ? LONG_URL : null,
	error: state === 'failed' ? LONG_SENTENCE : null,
})

export const connectedServer: McpServerStatus = {
	...server(0, 'ready'),
	authState: 'authenticated',
	toolCount: 123,
	tools: many(5, (i) => `${LONG_TOOL}_${i}`),
}

const stub = {
	getMcpStatus: async () => [
		server(0, 'authenticating'),
		server(1, 'failed'),
		server(2, 'rejected'),
	],
	getSubAgentMcpStatus: async () => [
		{ agentId: 'sub', agentName: LONG_NAME, servers: [server(3, 'failed')] },
	],
	listScheduledTasks: async () =>
		many(5, (i) => ({
			id: `task_${i}`,
			name: i % 2 ? `${SPACED_NAME} ${i}` : `${LONG_NAME}${i}`,
			prompt: LONG_SENTENCE,
			workflow: i === 0 ? 'quarterly-enterprise-finance-reconciliation-all' : null,
			schedule: 'every week on mon,tue,wed,thu,fri,sat,sun at 18:30',
			timezone: 'America/Argentina/ComodRivadavia',
			enabled: i % 2 === 0,
			nextRunAt: at,
			lastRunAt: at,
			lastError: i < 2 ? `Request to ${LONG_URL} failed` : null,
		})),
	searchHistory: async () =>
		many(20, (i) => ({
			id: `msg_${i}`,
			role: i % 2 ? 'user' : 'assistant',
			createdAt: at,
			snippet: `report ${LONG_URL} ${LONG_SENTENCE}`,
		})),
}

export const hare = { agent: { stub }, agentId: 'a' }
