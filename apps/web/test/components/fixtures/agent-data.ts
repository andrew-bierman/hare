// Hostile settings, runs, files, skills and `/api` answers for agent.tsx.
import type { AgentSettings } from '@hare/core'
import { type McpServerStatus, parseDefinition } from '@hare/definition'
import type { ApiRoute } from '../fixture'
import {
	ISO_DATE,
	LONG_CODE,
	LONG_FILENAME,
	LONG_ID,
	LONG_MODEL,
	LONG_NAME,
	LONG_TOOL,
	LONG_URL,
	LONG_WORD,
	SPACED_NAME,
	many,
} from '../hostile'

/** A gateway model id, which the definition schema accepts. */
const MODEL = LONG_MODEL.slice(1)
const NOW = Date.parse(ISO_DATE)

export const runs = many(5, (i) => ({
	id: `run${i}`,
	agentId: 'a',
	agentName: i % 2 ? LONG_NAME : SPACED_NAME,
	trigger: (['chat', 'schedule', 'webhook'] as const)[i % 3] ?? 'chat',
	status: (['completed', 'error', 'aborted'] as const)[i % 3] ?? 'completed',
	model: LONG_MODEL,
	startedAt: NOW - i * 60_000,
	endedAt: NOW,
	durationMs: 987_654_321,
	tokens: 987_654_321,
	toolCalls: 12_345,
	toolFailures: 3,
}))

export const settings: AgentSettings = {
	agent: { id: 'a', name: LONG_NAME, versionNumber: 3 },
	canEdit: true,
	definition: parseDefinition({
		name: LONG_NAME,
		model: { id: MODEL },
		instructions: `${LONG_URL} ${LONG_WORD}`,
		blocks: [{ label: 'notes', description: LONG_WORD, writable: true }],
		mcp: { servers: [{ name: 'enterprise-analytics-production', url: LONG_URL }] },
	}),
	sent: { model: 'provider-default', fallback: 'provider-default' },
	options: {
		chat: [
			{
				id: MODEL,
				label: LONG_MODEL,
				price: { input: 123456789, output: 123456789 },
				contextWindow: 1_000_000,
				maxOutputTokens: 100_000,
				supportsVision: true,
				supportsStructuredOutput: true,
				supportsReasoning: true,
				cacheWrite: null,
				efforts: [],
				deprecationDate: '2027-01-01',
			},
		],
		tts: [],
		stt: [],
		byok: { chat: [], tts: [], stt: [], live: [] },
	},
	orgTimezone: 'America/Argentina/ComodRivadavia',
	setup: ['add-mcp-server', 'enable-voice'],
	subrequestBudget: { limit: 1000, reserve: 100 },
}

export const uploaded = (index: number) => ({
	id: `f${index}`,
	filename: `${index}_${LONG_FILENAME}`,
	mediaType: 'text/plain',
	size: 9_876_543,
	url: `/api/v1/orgs/o/agents/a/files/f${index}`,
	workspacePath: `/workspace/uploads/${LONG_ID}/${LONG_FILENAME}`,
	createdAt: ISO_DATE,
})

export const skill = (i: number) => ({
	id: `s${i}`,
	agentId: 'a',
	archivedAt: null,
	slug: `weekly-${i}-${LONG_WORD.slice(0, 39).toLowerCase()}`,
	command: `/weekly-${i}-${LONG_WORD.slice(0, 39).toLowerCase()}`,
	title: SPACED_NAME,
	description: `${LONG_URL} ${LONG_WORD}`,
	body: `${LONG_CODE}\n${LONG_WORD}`,
	status: 'active' as const,
	authoredBy: i % 2 ? ('agent' as const) : ('user' as const),
	lastUsedAt: ISO_DATE,
	createdAt: ISO_DATE,
	updatedAt: ISO_DATE,
})

export const webhook = {
	configured: true,
	enabled: true,
	url: LONG_URL,
	lastStatus: 'rejected',
	lastReceivedAt: ISO_DATE,
	lastRejectedAt: ISO_DATE,
	lastRejectionReason: 'member_left',
}

export const agentApi: ApiRoute[] = [
	[/^POST .*connect-token/, { token: 't' }],
	[/^GET .*\/agents\/a\/files\/f\d/, `${LONG_URL}\n${LONG_WORD}`],
	[/^GET .*\/agents\/a\/files/, { files: many(8, uploaded) }],
	[/^GET .*\/agents\/a\/settings/, settings],
	[/^GET .*\/skills/, { skills: many(3, skill) }],
	[/^GET .*\/webhook/, webhook],
	[/^GET .*\/provider-keys/, []],
]

export const server = (name: string, state: McpServerStatus['state']): McpServerStatus => ({
	name,
	url: LONG_URL,
	state,
	authUrl: LONG_URL,
	error: state === 'failed' ? `Error ${LONG_ID}` : null,
	transport: 'streamable-http',
	authState: 'authenticated',
	lastConnectedAt: ISO_DATE,
	toolCount: 1234,
	tools: [LONG_TOOL],
})
