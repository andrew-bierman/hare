import { parseDefinition } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import {
	AsyncToolStore,
	formatAsyncToolCompletion,
	isAsyncEligibleTool,
	resolveAsyncToolCall,
	type SqlExec,
	type SqlValue,
	toolDetachedConfig,
} from '../src/async-tools'
import { mcpToolRefusalReason } from '../src/mcp'
import { StepBoundaryFence } from '../src/workflows/step-turns'

describe('async tool calls (#706)', () => {
	it('builds detached config mirroring subAgentDetachedConfig', () => {
		const def = parseDefinition({
			name: 'Async Agent',
			model: { id: '@cf/test/plain' },
			instructions: 'Help.',
			tools: {
				async: {
					enabled: true,
					tools: ['web_fetch'],
					maxConcurrent: 3,
					defaultBudgetMs: 45_000,
					maxBudgetMs: 120_000,
				},
			},
		})
		expect(toolDetachedConfig(def, 'web_fetch')).toEqual({
			notify: true,
			maxBudgetMs: 45_000,
			noProgressBudgetMs: 45_000,
		})

		const clamped = parseDefinition({
			name: 'Clamped',
			model: { id: '@cf/test/plain' },
			instructions: 'Help.',
			tools: {
				async: {
					enabled: true,
					defaultBudgetMs: 200_000,
					maxBudgetMs: 60_000,
				},
			},
		})
		expect(toolDetachedConfig(clamped, 'execute').maxBudgetMs).toBe(60_000)
	})

	it('formats deterministic completion messages matching sub-agent style', () => {
		expect(
			formatAsyncToolCompletion(
				{ handleId: 'tool_1', toolName: 'web_fetch' },
				{ status: 'completed', summary: 'Fetched 42 rows' },
			),
		).toBe('Background tool "web_fetch" (run tool_1) finished:\n\nFetched 42 rows')

		expect(
			formatAsyncToolCompletion(
				{ handleId: 'tool_2', toolName: 'execute' },
				{ status: 'timed_out' },
			),
		).toBe(
			'Background tool "execute" (run tool_2) gave up after reaching its time budget and was stopped.',
		)

		expect(
			formatAsyncToolCompletion(
				{ handleId: 'tool_3', toolName: 'tool_github_search' },
				{ status: 'failed', error: '502 Bad Gateway' },
			),
		).toBe('Background tool "tool_github_search" (run tool_3) failed: 502 Bad Gateway')
	})

	it('enforces eligibility, allowlist, and _async overrides while stripping _async', () => {
		const def = parseDefinition({
			name: 'Async Agent',
			model: { id: '@cf/test/plain' },
			instructions: 'Help.',
			tools: {
				async: {
					enabled: true,
					tools: ['web_fetch'],
				},
			},
		})

		expect(isAsyncEligibleTool('execute')).toBe(true)
		expect(isAsyncEligibleTool('web_fetch')).toBe(true)
		expect(isAsyncEligibleTool('web_search')).toBe(true)
		expect(isAsyncEligibleTool('tool_github_issues')).toBe(true)
		expect(isAsyncEligibleTool('read_tool_output')).toBe(false)
		expect(isAsyncEligibleTool('search_history')).toBe(false)
		expect(isAsyncEligibleTool('list_reminders')).toBe(false)
		expect(isAsyncEligibleTool('save_skill')).toBe(false)

		// Allowlisted tool defaults to async, unless _async: false
		expect(
			resolveAsyncToolCall({ def, toolName: 'web_fetch', input: { url: 'https://example.com' } }),
		).toEqual({
			async: true,
			cleanInput: { url: 'https://example.com' },
		})
		expect(
			resolveAsyncToolCall({
				def,
				toolName: 'web_fetch',
				input: { url: 'https://example.com', _async: false },
			}),
		).toEqual({
			async: false,
			cleanInput: { url: 'https://example.com' },
		})

		// Non-allowlisted eligible tool opts in via _async: true and strips _async
		expect(
			resolveAsyncToolCall({
				def,
				toolName: 'execute',
				input: { code: 'return 1', _async: true },
			}),
		).toEqual({
			async: true,
			cleanInput: { code: 'return 1' },
		})

		// Local reads stay strictly synchronous even with _async: true
		expect(
			resolveAsyncToolCall({
				def,
				toolName: 'read_tool_output',
				input: { id: 'to_1', _async: true },
			}),
		).toEqual({
			async: false,
			cleanInput: { id: 'to_1' },
		})
	})

	it('refuses MCP background runs when disabled or unauthenticated (#707)', () => {
		expect(mcpToolRefusalReason(undefined)).toBe('MCP server is not configured.')
		expect(
			mcpToolRefusalReason({
				name: 'github',
				url: 'https://mcp.example.com',
				state: 'ready',
				authUrl: null,
				error: null,
				disabled: true,
				authState: 'authenticated',
			}),
		).toBe('MCP server "github" is disabled.')
		expect(
			mcpToolRefusalReason({
				name: 'github',
				url: 'https://mcp.example.com',
				state: 'ready',
				authUrl: null,
				error: null,
				authState: 'expired',
			}),
		).toBe('MCP server "github" requires authentication (expired).')
		expect(
			mcpToolRefusalReason({
				name: 'github',
				url: 'https://mcp.example.com',
				state: 'ready',
				authUrl: null,
				error: null,
				authState: 'authenticated',
			}),
		).toBeNull()
	})

	it('fences async completions behind active workflow step boundaries', async () => {
		const fence = new StepBoundaryFence()
		const events: string[] = []
		fence.enter('workflow:run-1:step-1')
		expect(fence.isFenced).toBe(true)

		const delivery = fence.runBehindFence(() => {
			events.push('delivered')
			return Promise.resolve()
		})
		await Promise.resolve()
		expect(events).toEqual([])

		fence.leave('workflow:run-1:step-1')
		await delivery
		expect(fence.isFenced).toBe(false)
		expect(events).toEqual(['delivered'])
	})

	it('persists, lists, finishes, and queues deliveries in AsyncToolStore', () => {
		const rows = new Map<
			string,
			{
				handleId: string
				threadId: string
				toolCallId: string
				toolName: string
				serverId: string | null
				status: 'running' | 'completed' | 'timed_out' | 'failed' | 'cancelled'
				startedAt: number
				deadlineAt: number
				endedAt: number | null
				summary: string | null
				error: string | null
				scheduleId: string | null
				deliveryPending: number
				deliveryText: string | null
			}
		>()

		const createdIndexes: string[] = []
		let pendingDeliverySelects = 0
		const sql: SqlExec = ((strings: TemplateStringsArray, ...values: SqlValue[]) => {
			const q = strings.join('?').replace(/\s+/g, ' ').trim()
			if (q.startsWith('CREATE TABLE')) return []
			if (q.startsWith('CREATE INDEX')) {
				createdIndexes.push(q)
				return []
			}
			if (q.startsWith('INSERT INTO hare_async_tools')) {
				const [
					handleId,
					threadId,
					toolCallId,
					toolName,
					serverId,
					startedAt,
					deadlineAt,
					scheduleId,
				] = values as [string, string, string, string, string | null, number, number, string | null]
				rows.set(handleId, {
					handleId,
					threadId,
					toolCallId,
					toolName,
					serverId,
					status: 'running',
					startedAt,
					deadlineAt,
					endedAt: null,
					summary: null,
					error: null,
					scheduleId,
					deliveryPending: 0,
					deliveryText: null,
				})
				return []
			}
			if (q.includes('WHERE handle_id = ? LIMIT 1')) {
				const row = rows.get(values[0] as string)
				return row ? [row] : []
			}
			if (q.includes('SELECT COUNT(*) AS n FROM hare_async_tools')) {
				const threadId = values[0] as string
				const n = [...rows.values()].filter(
					(r) => r.threadId === threadId && r.status === 'running',
				).length
				return [{ n }]
			}
			if (q.includes('WHERE server_id = ? AND status =')) {
				const serverId = values[0] as string
				return [...rows.values()].filter((r) => r.serverId === serverId && r.status === 'running')
			}
			if (q.includes('WHERE thread_id = ? ORDER BY started_at DESC')) {
				const [threadId, limit] = values as [string, number]
				return [...rows.values()]
					.filter((r) => r.threadId === threadId)
					.sort((a, b) => b.startedAt - a.startedAt)
					.slice(0, limit)
			}
			if (q.includes('RETURNING handle_id AS handleId')) {
				const [status, endedAt, summary, error, handleId] = values as [
					'completed' | 'timed_out' | 'failed' | 'cancelled',
					number,
					string | null,
					string | null,
					string,
				]
				const row = rows.get(handleId)
				if (!row || row.status !== 'running') return []
				row.status = status
				row.endedAt = endedAt
				row.summary = summary
				row.error = error
				return [{ handleId }]
			}
			if (q.includes('SET delivery_pending = 1')) {
				const [text, handleId] = values as [string, string]
				const row = rows.get(handleId)
				if (row) {
					row.deliveryPending = 1
					row.deliveryText = text
				}
				return []
			}
			if (q.includes('WHERE thread_id = ? AND delivery_pending = 1')) {
				pendingDeliverySelects += 1
				const threadId = values[0] as string
				return [...rows.values()]
					.filter((r) => r.threadId === threadId && r.deliveryPending === 1 && r.deliveryText)
					.map((r) => ({ handleId: r.handleId, text: r.deliveryText! }))
			}
			if (q.includes('SET delivery_pending = 0')) {
				const row = rows.get(values[0] as string)
				if (row) row.deliveryPending = 0
				return []
			}
			return []
		}) as SqlExec

		const store = new AsyncToolStore(sql)
		store.insert({
			handleId: 'tool_a',
			threadId: 't1',
			toolCallId: 'tc_1',
			toolName: 'tool_github_pr',
			serverId: 'github',
			startedAt: 100,
			deadlineAt: 10_100,
			scheduleId: 'sched_1',
		})
		store.insert({
			handleId: 'tool_b',
			threadId: 't1',
			toolCallId: 'tc_2',
			toolName: 'web_fetch',
			serverId: null,
			startedAt: 200,
			deadlineAt: 10_200,
			scheduleId: 'sched_2',
		})

		expect(store.countRunning('t1')).toBe(2)
		expect(store.listRunningByServer('github').map((r) => r.handleId)).toEqual(['tool_a'])
		expect(store.list('t1', 10).map((r) => r.handleId)).toEqual(['tool_b', 'tool_a'])

		expect(
			store.finish({ handleId: 'tool_a', status: 'completed', endedAt: 500, summary: 'ok' }),
		).toBe(true)
		expect(store.finish({ handleId: 'tool_a', status: 'cancelled', endedAt: 600 })).toBe(false)
		expect(store.countRunning('t1')).toBe(1)
		expect(store.get('tool_a')?.summary).toBe('ok')

		store.queueDelivery('tool_a', 'Background tool finished')
		expect(store.listPendingDeliveries('t1')).toEqual([
			{ handleId: 'tool_a', text: 'Background tool finished' },
		])
		store.clearPendingDelivery('tool_a')
		expect(store.listPendingDeliveries('t1')).toEqual([])
		const selectsAfterDrain = pendingDeliverySelects
		// Repeated idle checks on the drained thread skip SQLite SELECTs until queueDelivery invalidates.
		expect(store.listPendingDeliveries('t1')).toEqual([])
		expect(pendingDeliverySelects).toBe(selectsAfterDrain)
		expect(createdIndexes).toEqual([
			expect.stringContaining('hare_async_tools_thread_idx'),
			expect.stringContaining('hare_async_tools_server_running_idx'),
			expect.stringContaining('hare_async_tools_thread_running_idx'),
			expect.stringContaining('hare_async_tools_pending_delivery_idx'),
		])
	})
})
