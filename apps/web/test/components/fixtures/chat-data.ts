// Hostile chat thread, runs and MCP prompts for chat.tsx.
import type { ElicitationPrompt, McpServerStatus } from '@hare/definition'
import type { UIMessage } from 'ai'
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

const NOW = Date.parse(ISO_DATE)

export const mcp = (name: string, state: McpServerStatus['state']): McpServerStatus => ({
	name,
	url: LONG_URL,
	state,
	authUrl: LONG_URL,
	error: state === 'failed' ? `Error ${LONG_ID}` : null,
})

const tool = (id: string, extra: Record<string, unknown>) =>
	({ type: `tool-${LONG_TOOL}`, toolCallId: id, ...extra }) as unknown as UIMessage['parts'][number]

export const toolParts = [
	{ type: 'reasoning', text: `Thinking about ${LONG_WORD} ${LONG_URL}`, state: 'done' } as const,
	tool('t1', {
		state: 'output-available',
		input: { target: LONG_URL },
		output: {
			url: LONG_URL,
			summary: LONG_WORD,
			_toolOutput: {
				id: LONG_ID,
				totalChars: 245000,
				totalLines: 4820,
				hint: 'Call read_tool_output.',
			},
		},
	}),
	tool('t2', { state: 'output-error', input: { q: LONG_WORD }, errorText: `Failed ${LONG_ID}` }),
	tool('t3', {
		state: 'approval-requested',
		input: { endpoint: LONG_URL, payload: LONG_WORD },
		approval: { id: 'appr' },
	}),
]

export const userMessage: UIMessage = {
	id: 'u1',
	role: 'user',
	parts: [
		{ type: 'text', text: `Please inspect ${LONG_WORD} and ${LONG_URL}` },
		{ type: 'file', url: '/api/v1/f/1', mediaType: 'text/plain', filename: LONG_FILENAME },
	],
}
export const assistantMessage: UIMessage = {
	id: 'a1',
	role: 'assistant',
	parts: [
		...toolParts,
		{
			type: 'text',
			text: `# ${LONG_WORD}\n\n${LONG_URL}\n\n\`${LONG_ID}\`\n\n\`\`\`ts\n${LONG_CODE}\n\`\`\``,
		},
		{ type: 'source-url', sourceId: 's1', url: LONG_URL, title: LONG_WORD },
	],
}
export const taskMessage: UIMessage = {
	id: 'task1',
	role: 'user',
	metadata: { source: 'task', name: `task_${LONG_ID}`, status: 'error' },
	parts: [{ type: 'text', text: `Finished:\n\nFailed fetching ${LONG_URL} ${LONG_WORD}` }],
}

export const run = (runId: string, status: string) => ({
	runId,
	parentToolCallId: 't1',
	agentType: LONG_NAME,
	status,
	parts: [{ type: 'text', text: `Streaming ${LONG_WORD} ${LONG_URL}` }],
	progress: { fraction: 0.4, phase: LONG_WORD, message: LONG_URL },
	milestones: many(6, (i) => ({ name: `${i}-${LONG_WORD.slice(0, 80)}`, sequence: i, at: NOW })),
	inputPreview: { query: LONG_URL },
	error: status === 'error' ? `Sub-agent failed ${LONG_ID}` : undefined,
})
export const background = (handleId: string, status: 'running' | 'failed') => ({
	handleId,
	threadId: 'th',
	toolCallId: 't1',
	toolName: LONG_TOOL,
	serverId: null,
	status,
	startedAt: Date.now() - 65_000,
	deadlineAt: Date.now() + 65_000,
	endedAt: null,
	summary: null,
	error: status === 'failed' ? `Background failed ${LONG_URL}` : null,
})

export const noop = () => {}
export const runsFor = () => []
export const cancel = async () => {}
export const messageProps = {
	conversationId: 'a',
	streaming: false,
	queued: false,
	time: NOW,
	onApprovalResponse: noop,
	getRunsForToolCall: runsFor,
	getAsyncRunsForToolCall: runsFor,
	onCancelAsyncTool: cancel,
}

export const prompts: ElicitationPrompt[] = [
	{
		id: 'e1',
		mode: 'form',
		server: `enterprise_server_${LONG_WORD}`,
		expiresAt: Date.now() + 300_000,
		message: `Provide values for ${LONG_WORD}`,
		fields: [
			{
				key: 'url',
				label: LONG_WORD,
				description: LONG_URL,
				type: 'text',
				format: 'uri',
				required: true,
				default: LONG_URL,
			},
			{
				key: 'mode',
				label: SPACED_NAME,
				type: 'select',
				required: false,
				options: [{ value: 'a', label: LONG_WORD }],
				default: 'a',
			},
			{
				key: 'many',
				label: 'Pick',
				type: 'multiselect',
				required: false,
				options: [{ value: 'a', label: LONG_ID }],
			},
		],
	},
	{
		id: 'e2',
		mode: 'url',
		server: LONG_NAME,
		expiresAt: Date.now() + 300_000,
		message: `Authorize ${LONG_WORD}`,
		url: LONG_URL,
	},
] as ElicitationPrompt[]

export const chatStub = {
	getSettings: {},
	getMessageTimes: {},
	getTurns: [{ answeredBy: LONG_MODEL, costMicroUsd: 123456 }],
	getMcpStatus: [mcp(LONG_NAME, 'failed'), mcp(LONG_TOOL, 'authenticating')],
	getPostTurnErrors: [{ kind: 'compaction', message: `Failed ${LONG_ID}`, createdAt: NOW }],
	getElicitations: prompts,
	getSubAgentMcpStatus: [],
}
