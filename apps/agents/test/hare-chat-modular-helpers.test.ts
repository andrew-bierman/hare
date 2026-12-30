import { AgentDefinitionV1 } from '@hare/definition'
import type { MCPServersState } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import type { AsyncToolRow, AsyncToolStore } from '../src/async-tools'
import { HareAsyncToolController } from '../src/hare-chat-async-tools'
import {
	httpsOnly,
	isApiChannel,
	isAsyncIterable,
	parseVoiceControl,
	summarizeAsyncToolOutput,
	taskName,
	toolErrorText,
	voiceRate,
} from '../src/hare-chat-helpers'
import {
	buildMcpServerStatus,
	buildMcpToolDescriptors,
	findMcpServerStatus,
	mcpUrlProblemForEnv,
	otlpEndpointProblemForEnv,
	registeredMcpTransport,
	runtimeSecretsFromEnv,
} from '../src/hare-chat-mcp-helpers'
import { StepBoundaryFence } from '../src/workflows/step-turns'

function createInMemoryAsyncToolStore() {
	const rows = new Map<string, AsyncToolRow>()
	const store = {
		ensureTable() {},
		insert(row: {
			handleId: string
			threadId: string
			toolCallId: string
			toolName: string
			serverId: string | null
			startedAt: number
			deadlineAt: number
			scheduleId: string | null
		}) {
			rows.set(row.handleId, {
				...row,
				status: 'running',
				endedAt: null,
				summary: null,
				error: null,
				deliveryPending: 0,
				deliveryText: null,
			})
		},
		get(handleId: string) {
			return rows.get(handleId)
		},
		list(threadId: string, limit = 50) {
			return [...rows.values()]
				.filter((r) => r.threadId === threadId)
				.sort((a, b) => b.startedAt - a.startedAt)
				.slice(0, limit)
		},
		countRunning(threadId: string) {
			let count = 0
			for (const r of rows.values()) {
				if (r.threadId === threadId && r.status === 'running') count++
			}
			return count
		},
		listRunningByServer(serverId: string) {
			return [...rows.values()].filter((r) => r.serverId === serverId && r.status === 'running')
		},
		finish(options: {
			handleId: string
			status: Exclude<AsyncToolRow['status'], 'running'>
			endedAt: number
			summary?: string | null
			error?: string | null
		}) {
			const row = rows.get(options.handleId)
			if (!row || row.status !== 'running') return false
			row.status = options.status
			row.endedAt = options.endedAt
			row.summary = options.summary ?? null
			row.error = options.error ?? null
			return true
		},
		queueDelivery(handleId: string, text: string) {
			const row = rows.get(handleId)
			if (!row) return
			row.deliveryPending = 1
			row.deliveryText = text
		},
		listPendingDeliveries(threadId: string) {
			return [...rows.values()]
				.filter(
					(r) => r.threadId === threadId && r.deliveryPending === 1 && r.deliveryText !== null,
				)
				.map((r) => ({ handleId: r.handleId, text: r.deliveryText! }))
		},
		clearPendingDelivery(handleId: string) {
			const row = rows.get(handleId)
			if (row) row.deliveryPending = 0
		},
	}
	return { rows, store: store as unknown as AsyncToolStore }
}

describe('hare-chat-helpers', () => {
	it('parses voice catalog rates across units', () => {
		expect(voiceRate({ 'per minute': 600 }, 'stt')).toEqual({ price: 600, per: 60 })
		expect(voiceRate({ 'per second': 10 }, 'stt')).toEqual({ price: 10, per: 1 })
		expect(voiceRate({ 'per 1k chars': 150 }, 'tts')).toEqual({ price: 150, per: 1_000 })
		expect(voiceRate({ 'per char': 2 }, 'tts')).toEqual({ price: 2, per: 1 })
		expect(voiceRate(undefined, 'stt')).toBeUndefined()
	})

	it('restricts httpsOnly to valid https URLs and rejects unsafe schemes', () => {
		expect(httpsOnly('https://auth.example.com/login')).toBe('https://auth.example.com/login')
		expect(httpsOnly('HTTPS://auth.example.com/login')).toBe('HTTPS://auth.example.com/login')
		expect(httpsOnly('http://auth.example.com/login')).toBeNull()
		expect(httpsOnly('javascript:alert(1)')).toBeNull()
		expect(httpsOnly('not a url')).toBeNull()
		expect(httpsOnly(null)).toBeNull()
	})

	it('parses valid voice control frames and fast-rejects non-control strings', () => {
		expect(parseVoiceControl('{"type":"start_call"}')).toEqual({ type: 'start_call' })
		expect(parseVoiceControl('  {"type":"text_message","text":"hello"}')).toEqual({
			type: 'text_message',
			text: 'hello',
		})
		expect(parseVoiceControl('plain user text')).toBeNull()
		expect(parseVoiceControl('{"noType":1}')).toBeNull()
		expect(parseVoiceControl('[1,2,3]')).toBeNull()
		expect(parseVoiceControl('{"type":123}')).toBeNull()
		expect(parseVoiceControl('{"type":"broken')).toBeNull()
	})

	it('handles toolErrorText, isApiChannel, isAsyncIterable, taskName, and summarizeAsyncToolOutput', () => {
		expect(toolErrorText({ content: [{ type: 'text', text: 'boom' }] })).toBe('boom')
		expect(toolErrorText({})).toBe('Tool call failed')
		expect(isApiChannel('api')).toBe(true)
		expect(isApiChannel('api-event')).toBe(true)
		expect(isApiChannel('voice')).toBe(false)
		expect(isAsyncIterable((async function* () {})())).toBe(true)
		expect(isAsyncIterable('not-iterable')).toBe(false)
		expect(taskName({ display: { name: 'researcher' } } as never)).toBe('researcher')
		expect(taskName({} as never)).toBe('sub-agent')
		expect(summarizeAsyncToolOutput('ok')).toBe('ok')
		expect(summarizeAsyncToolOutput({ a: 1 })).toBe('{\n  "a": 1\n}')
	})
})

describe('hare-chat-mcp-helpers', () => {
	const def = AgentDefinitionV1.parse({
		name: 'mcp-agent',
		model: { id: 'openai/gpt-5' },
		instructions: '',
		mcp: {
			servers: [
				{ name: 'docs', url: 'https://docs.example.com/mcp', transport: 'auto', approval: 'auto' },
				{
					name: 'blocked',
					url: 'https://hare.example.com/mcp',
					transport: 'sse',
					approval: 'auto',
				},
				{
					name: 'hidden',
					url: 'https://hidden.example.com/mcp',
					transport: 'auto',
					approval: 'never',
				},
			],
		},
	})
	const env = {
		HARE_WEB_ORIGIN: 'https://hare.example.com',
		HARE_CONNECT_SECRET: 'sec-1',
		VAPID_PRIVATE_KEY: '',
		CF_ANALYTICS_TOKEN: 'tok-2',
	}

	it('parses registered transport and extracts runtime secrets', () => {
		expect(registeredMcpTransport(null)).toBe('auto')
		expect(registeredMcpTransport('{"transport":{"type":"streamable-http"}}')).toBe(
			'streamable-http',
		)
		expect(registeredMcpTransport('{bad')).toBe('unknown')
		expect(runtimeSecretsFromEnv(env)).toEqual(['sec-1', 'tok-2'])
		expect(mcpUrlProblemForEnv(env, 'https://docs.example.com/mcp')).toBeNull()
		expect(mcpUrlProblemForEnv(env, 'https://hare.example.com/mcp')).toBeTruthy()
		expect(otlpEndpointProblemForEnv({}, 'https://otel.example.com/v1/traces')).toContain(
			'HARE_WEB_ORIGIN',
		)
	})

	it('builds MCP server status snapshots and single-server lookups consistently', () => {
		const mcpState = {
			servers: {
				docs: {
					state: 'ready',
					auth_url: null,
					error: null,
					server_url: 'https://docs.example.com/mcp',
				},
			},
			tools: [
				{ serverId: 'docs', name: 'search' },
				{ serverId: 'docs', name: 'read' },
			],
		} as unknown as MCPServersState

		const all = buildMcpServerStatus({ def, mcpState, env })
		expect(all).toHaveLength(3)
		expect(all[0]).toMatchObject({
			name: 'docs',
			state: 'ready',
			authState: 'none',
			toolCount: 2,
			tools: ['search', 'read'],
		})
		expect(all[1]).toMatchObject({
			name: 'blocked',
			state: 'rejected',
			toolCount: 0,
			tools: [],
		})

		const single = findMcpServerStatus({ def, mcpState, env, serverId: 'docs' })
		expect(single).toMatchObject({
			name: 'docs',
			state: 'ready',
			authState: 'none',
			toolCount: 2,
			tools: ['search', 'read'],
		})
		expect(findMcpServerStatus({ def, mcpState, env, serverId: 'missing' })).toBeUndefined()
	})

	it('filters out approval=never and rejected servers when building facet descriptors', () => {
		const descriptors = buildMcpToolDescriptors({
			def,
			env,
			tools: [
				{
					serverId: 'docs',
					name: 'search',
					inputSchema: { type: 'object' },
					annotations: { title: 'Search Docs' },
				},
				{ serverId: 'blocked', name: 'internal', inputSchema: { type: 'object' } },
				{ serverId: 'hidden', name: 'secret', inputSchema: { type: 'object' } },
			],
		})
		expect(descriptors).toHaveLength(1)
		expect(descriptors[0]).toMatchObject({
			serverId: 'docs',
			name: 'search',
			title: 'Search Docs',
		})
	})
})

describe('HareAsyncToolController', () => {
	const def = AgentDefinitionV1.parse({
		name: 'async-agent',
		model: { id: 'openai/gpt-5' },
		instructions: '',
		tools: {
			async: {
				enabled: true,
				maxConcurrent: 1,
				defaultBudgetMs: 10_000,
				maxBudgetMs: 30_000,
			},
		},
	})

	it('runs, enforces maxConcurrent, defers completion behind stepFence, and flushes after unlock', async () => {
		const { store } = createInMemoryAsyncToolStore()
		const stepFence = new StepBoundaryFence()
		const frames: string[] = []
		const submitted: string[] = []
		const waitTasks: Promise<unknown>[] = []
		const cancelSchedule = vi.fn(() => Promise.resolve(true))

		const controller = new HareAsyncToolController({
			store,
			stepFence,
			getSessionId: () => 'thread-1',
			scheduleDeadline: (_when, handleId) => Promise.resolve({ id: `sched-${handleId}` }),
			cancelSchedule,
			broadcast: (frame) => frames.push(frame),
			waitUntil: (promise) => waitTasks.push(promise),
			isIsolatedRun: () => false,
			isRunStopped: () => Promise.resolve(false),
			getPendingOps: () => Promise.resolve([]),
			waitSessionOp: () => Promise.resolve(),
			submitCompletionMessage: (messages) => {
				const textPart = messages[0]?.parts[0]
				if (textPart && 'text' in textPart) submitted.push(textPart.text)
				return Promise.resolve()
			},
		})

		stepFence.enter('step-1')
		let finishRun!: (val: unknown) => void
		const started = await controller.start({
			def,
			toolName: 'web_fetch',
			toolCallId: 'tc-1',
			serverId: null,
			turnId: 'turn-1',
			run: () => new Promise((resolve) => (finishRun = resolve)),
		})
		expect('handleId' in started).toBe(true)
		if (!('handleId' in started)) return

		const overflow = await controller.start({
			def,
			toolName: 'web_fetch',
			toolCallId: 'tc-2',
			serverId: null,
			turnId: 'turn-1',
			run: () => Promise.resolve('nope'),
		})
		expect(overflow).toEqual({
			error:
				'Too many background tools running (max 1). Wait for one to finish or cancel one with tool_cancel.',
		})

		finishRun({ ok: true })
		await Promise.all(waitTasks)

		expect(cancelSchedule).toHaveBeenCalledWith(`sched-${started.handleId}`)
		expect(submitted).toEqual([])
		expect(frames).toHaveLength(2)

		stepFence.leave('step-1')
		await controller.flushPendingDeliveries()
		expect(submitted).toHaveLength(1)
		expect(submitted[0]).toContain('web_fetch')
	})

	it('handles deadline timeout and cancelRunningByServer cleanly', async () => {
		const { store } = createInMemoryAsyncToolStore()
		const stepFence = new StepBoundaryFence()
		const submitted: string[] = []
		const waitTasks: Promise<unknown>[] = []
		const cancelSchedule = vi.fn(() => Promise.resolve(true))
		const abortedSignals: boolean[] = []

		const controller = new HareAsyncToolController({
			store,
			stepFence,
			getSessionId: () => 'thread-2',
			scheduleDeadline: (_when, handleId) => Promise.resolve({ id: `sched-${handleId}` }),
			cancelSchedule,
			broadcast: () => {},
			waitUntil: (promise) => waitTasks.push(promise),
			isIsolatedRun: () => false,
			isRunStopped: () => Promise.resolve(false),
			getPendingOps: () => Promise.resolve([]),
			waitSessionOp: () => Promise.resolve(),
			submitCompletionMessage: (messages) => {
				const textPart = messages[0]?.parts[0]
				if (textPart && 'text' in textPart) submitted.push(textPart.text)
				return Promise.resolve()
			},
		})

		const started = await controller.start({
			def,
			toolName: 'tool_docs_search',
			toolCallId: 'tc-mcp-1',
			serverId: 'docs',
			turnId: 'turn-2',
			run: (signal) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener('abort', () => {
						abortedSignals.push(true)
						reject(new Error('aborted'))
					})
				}),
		})
		expect('handleId' in started).toBe(true)
		if (!('handleId' in started)) return

		await controller.cancelRunningByServer('docs')
		await Promise.all(waitTasks)
		expect(abortedSignals).toEqual([true])
		expect(store.get(started.handleId)?.status).toBe('cancelled')
		expect(submitted).toEqual([])

		const started2 = await controller.start({
			def,
			toolName: 'web_fetch',
			toolCallId: 'tc-timeout-1',
			serverId: null,
			turnId: 'turn-3',
			run: (signal) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener('abort', () => reject(new Error('timed out')))
				}),
		})
		expect('handleId' in started2).toBe(true)
		if (!('handleId' in started2)) return

		await controller.onDeadline(started2.handleId)
		await Promise.all(waitTasks)
		expect(store.get(started2.handleId)?.status).toBe('timed_out')
		expect(submitted).toHaveLength(1)
		expect(submitted[0]).toContain('gave up after reaching its time budget')
	})
})
