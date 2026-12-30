import type { AgentDefinition, AsyncToolRunInfo, AsyncToolRunStatus } from '@hare/definition'
import { type ToolSet, tool, type UIMessage } from 'ai'
import {
	type AsyncToolStore,
	formatAsyncToolCompletion,
	makeAsyncToolEventFrame,
	toolDetachedConfig,
} from './async-tools'
import {
	summarizeAsyncToolOutput,
	TOOL_CANCEL_INPUT_SCHEMA,
	TOOL_STATUS_INPUT_SCHEMA,
} from './hare-chat-helpers'
import type { StepBoundaryFence } from './workflows/step-turns'

export interface AsyncToolHost {
	store: AsyncToolStore
	stepFence: StepBoundaryFence
	getSessionId: () => string
	scheduleDeadline: (when: Date, handleId: string) => Promise<{ id: string }>
	cancelSchedule: (scheduleId: string) => Promise<boolean>
	broadcast: (frame: string) => void
	waitUntil: (promise: Promise<unknown>) => void
	isIsolatedRun: () => boolean
	isRunStopped: () => Promise<boolean>
	getPendingOps: () => Promise<Array<{ operationId: string; status: string }>>
	waitSessionOp: (operationId: string) => Promise<unknown>
	submitCompletionMessage: (
		messages: UIMessage[],
		options: {
			idempotencyKey: string
			metadata: { source: 'async-tool'; handleId: string }
		},
	) => Promise<unknown>
}

/**
 * Manages background (async) tool runs for a `HareChat` Durable Object: persistence, deadline alarms,
 * cancellation, WebSocket progress frames, and step-fenced completion delivery (`#706`).
 */
export class HareAsyncToolController {
	readonly #host: AsyncToolHost
	readonly #aborts = new Map<string, AbortController>()

	constructor(host: AsyncToolHost) {
		this.#host = host
	}

	#broadcastEvent(row: Parameters<typeof makeAsyncToolEventFrame>[0]) {
		this.#host.broadcast(JSON.stringify(makeAsyncToolEventFrame(row)))
	}

	list(limit = 50): AsyncToolRunInfo[] {
		return this.#host.store.list(this.#host.getSessionId(), limit)
	}

	controlTools(): ToolSet {
		return {
			tool_status: tool({
				description:
					'Check the status and result of a background tool run started earlier in this thread.',
				inputSchema: TOOL_STATUS_INPUT_SCHEMA,
				execute: ({ handleId }) => {
					const row = this.#host.store.get(handleId)
					if (!row || row.threadId !== this.#host.getSessionId()) {
						return {
							found: false,
							error: `No background tool run found for "${handleId}".`,
						}
					}
					const elapsedMs = (row.endedAt ?? Date.now()) - row.startedAt
					return {
						found: true,
						handleId: row.handleId,
						toolCallId: row.toolCallId,
						toolName: row.toolName,
						status: row.status,
						startedAt: row.startedAt,
						deadlineAt: row.deadlineAt,
						elapsedMs,
						...(row.endedAt !== null && row.endedAt !== undefined && { endedAt: row.endedAt }),
						...(row.summary !== null && row.summary !== undefined && { summary: row.summary }),
						...(row.error !== null && row.error !== undefined && { error: row.error }),
					}
				},
			}),
			tool_cancel: tool({
				description: 'Cancel a running background tool by its handleId.',
				inputSchema: TOOL_CANCEL_INPUT_SCHEMA,
				execute: async ({ handleId }) => {
					const row = this.#host.store.get(handleId)
					if (!row || row.threadId !== this.#host.getSessionId()) {
						return {
							handleId,
							cancelled: false,
							error: `No background tool run found for "${handleId}".`,
						}
					}
					const cancelled = await this.cancel(handleId)
					return { handleId, status: cancelled ? 'cancelled' : row.status, cancelled }
				},
			}),
		}
	}

	async start(options: {
		def: AgentDefinition
		toolName: string
		toolCallId: string
		serverId: string | null
		turnId: string | null
		run: (signal: AbortSignal) => Promise<unknown>
	}): Promise<{ handleId: string; toolCallId: string; status: 'running' } | { error: string }> {
		const threadId = this.#host.getSessionId()
		if (this.#host.store.countRunning(threadId) >= options.def.tools.async.maxConcurrent) {
			return {
				error: `Too many background tools running (max ${options.def.tools.async.maxConcurrent}). Wait for one to finish or cancel one with tool_cancel.`,
			}
		}
		const handleId = `tool_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
		const startedAt = Date.now()
		const config = toolDetachedConfig(options.def, options.toolName)
		const deadlineAt = startedAt + config.maxBudgetMs
		const schedule = await this.#host.scheduleDeadline(new Date(deadlineAt), handleId)
		this.#host.store.insert({
			handleId,
			threadId,
			toolCallId: options.toolCallId,
			toolName: options.toolName,
			serverId: options.serverId,
			startedAt,
			deadlineAt,
			scheduleId: schedule.id,
		})
		const controller = new AbortController()
		this.#aborts.set(handleId, controller)
		this.#broadcastEvent({
			handleId,
			threadId,
			toolCallId: options.toolCallId,
			toolName: options.toolName,
			serverId: options.serverId,
			status: 'running',
			startedAt,
			deadlineAt,
		})

		const task = (async () => {
			try {
				const output = await options.run(controller.signal)
				const endedAt = Date.now()
				const summary = summarizeAsyncToolOutput(output)
				if (!this.#host.store.finish({ handleId, status: 'completed', endedAt, summary })) {
					return
				}
				await this.#host.cancelSchedule(schedule.id).catch(() => false)
				this.#broadcastEvent({
					handleId,
					threadId,
					toolCallId: options.toolCallId,
					toolName: options.toolName,
					serverId: options.serverId,
					status: 'completed',
					startedAt,
					deadlineAt,
					endedAt,
					summary,
				})
				await this.#deliverCompletion(
					{ handleId, threadId, toolName: options.toolName },
					{ status: 'completed', summary },
				)
			} catch (err) {
				if (controller.signal.aborted) return
				const endedAt = Date.now()
				const error =
					err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
				if (!this.#host.store.finish({ handleId, status: 'failed', endedAt, error })) {
					return
				}
				await this.#host.cancelSchedule(schedule.id).catch(() => false)
				this.#broadcastEvent({
					handleId,
					threadId,
					toolCallId: options.toolCallId,
					toolName: options.toolName,
					serverId: options.serverId,
					status: 'failed',
					startedAt,
					deadlineAt,
					endedAt,
					error,
				})
				await this.#deliverCompletion(
					{ handleId, threadId, toolName: options.toolName },
					{ status: 'failed', error },
				)
			} finally {
				this.#aborts.delete(handleId)
			}
		})()

		this.#host.waitUntil(task)
		return {
			handleId,
			toolCallId: options.toolCallId,
			status: 'running',
		}
	}

	async onDeadline(handleId: string): Promise<void> {
		const row = this.#host.store.get(handleId)
		if (!row || row.status !== 'running') return
		this.#aborts.get(handleId)?.abort('budget-exceeded')
		this.#aborts.delete(handleId)
		const endedAt = Date.now()
		if (!this.#host.store.finish({ handleId, status: 'timed_out', endedAt })) {
			return
		}
		this.#broadcastEvent({
			handleId: row.handleId,
			threadId: row.threadId,
			toolCallId: row.toolCallId,
			toolName: row.toolName,
			serverId: row.serverId,
			status: 'timed_out',
			startedAt: row.startedAt,
			deadlineAt: row.deadlineAt,
			endedAt,
		})
		await this.#deliverCompletion(row, { status: 'timed_out' })
	}

	async cancel(handleId: string): Promise<boolean> {
		const row = this.#host.store.get(handleId)
		if (!row || row.status !== 'running') return false
		this.#aborts.get(handleId)?.abort('cancelled')
		this.#aborts.delete(handleId)
		const endedAt = Date.now()
		if (!this.#host.store.finish({ handleId, status: 'cancelled', endedAt })) return false
		if (row.scheduleId) {
			await this.#host.cancelSchedule(row.scheduleId).catch(() => false)
		}
		this.#broadcastEvent({
			handleId: row.handleId,
			threadId: row.threadId,
			toolCallId: row.toolCallId,
			toolName: row.toolName,
			serverId: row.serverId,
			status: 'cancelled',
			startedAt: row.startedAt,
			deadlineAt: row.deadlineAt,
			endedAt,
		})
		return true
	}

	async cancelForThread(handleId: string): Promise<{ handleId: string; cancelled: boolean }> {
		const row = this.#host.store.get(handleId)
		if (!row || row.threadId !== this.#host.getSessionId()) {
			return { handleId, cancelled: false }
		}
		return { handleId, cancelled: await this.cancel(handleId) }
	}

	async cancelRunningInThread(): Promise<void> {
		for (const row of this.#host.store.list(this.#host.getSessionId())) {
			if (row.status === 'running') {
				await this.cancel(row.handleId)
			}
		}
	}

	async cancelRunningByServer(serverId: string): Promise<void> {
		await Promise.all(
			this.#host.store.listRunningByServer(serverId).map((row) => this.cancel(row.handleId)),
		)
	}

	async #deliverCompletion(
		run: { handleId: string; threadId: string; toolName: string },
		result: {
			status: Exclude<AsyncToolRunStatus, 'running'>
			summary?: string | null
			error?: string | null
		},
	) {
		const text = formatAsyncToolCompletion(run, result)
		if (!text) return
		// Isolated workflow step turns must never start a post-step turn after stopping or settling.
		if (this.#host.isIsolatedRun()) {
			if (await this.#host.isRunStopped()) return
			const pending = await this.#host.getPendingOps()
			if (!pending.some((op) => op.status === 'running')) return
		}
		if (this.#host.stepFence.isFenced) {
			this.#host.store.queueDelivery(run.handleId, text)
			return
		}
		await this.#submitCompletion(run.handleId, text)
	}

	async #submitCompletion(handleId: string, text: string) {
		await this.#host.stepFence.runBehindFence(async () => {
			for (const op of await this.#host.getPendingOps()) {
				if (op.status === 'running') await this.#host.waitSessionOp(op.operationId)
			}
			await this.#host.submitCompletionMessage(
				[
					{
						id: crypto.randomUUID(),
						role: 'user',
						parts: [{ type: 'text', text }],
					},
				],
				{
					idempotencyKey: `async-tool-finish:${handleId}`,
					metadata: {
						source: 'async-tool',
						handleId,
					},
				},
			)
			this.#host.store.clearPendingDelivery(handleId)
		})
	}

	async flushPendingDeliveries(): Promise<void> {
		if (this.#host.stepFence.isFenced) return
		for (const item of this.#host.store.listPendingDeliveries(this.#host.getSessionId())) {
			await this.#submitCompletion(item.handleId, item.text).catch((err: unknown) =>
				console.error('Delivering fenced async tool completion failed', err),
			)
		}
	}

	async reconcileOnStart(): Promise<void> {
		try {
			const now = Date.now()
			for (const row of this.#host.store.list(this.#host.getSessionId())) {
				if (row.status === 'running' && row.deadlineAt <= now) {
					await this.onDeadline(row.handleId)
				}
			}
			await this.flushPendingDeliveries()
		} catch (error) {
			console.error('Reconciling async tools on start failed', error)
		}
	}
}
