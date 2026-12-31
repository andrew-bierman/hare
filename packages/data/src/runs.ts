// The org-wide mirror of agent runs (`agent_runs`), written by hare-agents as a turn starts, steps and ends.
import type { RunStatus, RunTrigger } from '@hare/kit'
import { and, eq, lt, sql } from 'drizzle-orm'
import type { Db } from './index'
import { agentRuns, agentRunTools } from './schema'

/** A running run that has not taken a step for this long lost its agent; it is no longer live. */
export const RUN_STALE_MS = 60 * 60 * 1000
/** Runs are kept a little longer than the longest activity window (90 days). */
const RUN_RETENTION_MS = 92 * 24 * 60 * 60 * 1000

/** Calls of one tool; `server` is the MCP server that offers it, or empty for one of Hare's own. */
export interface RunToolCount {
	server: string
	tool: string
	calls: number
	failures: number
}

/** Opens a run, or reopens it when the same turn starts again after a recovery or an approval. */
export async function startAgentRun(
	db: Db,
	input: {
		id: string
		orgId: string
		agentId: string
		trigger: RunTrigger
		model: string
		at: Date
	},
) {
	await db
		.insert(agentRuns)
		.values({
			id: input.id,
			organizationId: input.orgId,
			agentId: input.agentId,
			trigger: input.trigger,
			model: input.model,
			startedAt: input.at,
			updatedAt: input.at,
		})
		.onConflictDoUpdate({
			target: agentRuns.id,
			set: { status: 'running', endedAt: null, updatedAt: input.at },
		})
}

/** Each `agent_run_tools` row binds 5 parameters; 18 rows = 90 params (safely under D1's 100-param limit). */
const TOOL_UPSERT_CHUNK_SIZE = 18

function aggregateToolCounts(tools: readonly RunToolCount[]): RunToolCount[] {
	if (tools.length <= 1) return [...tools]
	const byKey = new Map<string, RunToolCount>()
	for (const t of tools) {
		const key = `${t.server}\0${t.tool}`
		const existing = byKey.get(key)
		if (existing) {
			existing.calls += t.calls
			existing.failures += t.failures
		} else {
			byKey.set(key, { server: t.server, tool: t.tool, calls: t.calls, failures: t.failures })
		}
	}
	return [...byKey.values()]
}

/** Adds what a run used since the last call and, with `status`, closes it. */
export async function updateAgentRun(
	db: Db,
	input: {
		id: string
		at: Date
		inputTokens?: number
		outputTokens?: number
		tools?: RunToolCount[]
		status?: Exclude<RunStatus, 'running'>
	},
) {
	const { id, at, inputTokens = 0, outputTokens = 0, tools = [], status } = input
	let calls = 0
	let failures = 0
	for (const t of tools) {
		calls += t.calls
		failures += t.failures
	}
	const runUpdate = db
		.update(agentRuns)
		.set({
			updatedAt: at,
			inputTokens: sql`${agentRuns.inputTokens} + ${inputTokens}`,
			outputTokens: sql`${agentRuns.outputTokens} + ${outputTokens}`,
			toolCalls: sql`${agentRuns.toolCalls} + ${calls}`,
			toolFailures: sql`${agentRuns.toolFailures} + ${failures}`,
			...(status && { status, endedAt: at }),
		})
		.where(eq(agentRuns.id, id))
	if (tools.length === 0) {
		await runUpdate
		return
	}
	const mergedTools = aggregateToolCounts(tools)
	const toolUpserts = []
	for (let i = 0; i < mergedTools.length; i += TOOL_UPSERT_CHUNK_SIZE) {
		const chunk = mergedTools.slice(i, i + TOOL_UPSERT_CHUNK_SIZE)
		toolUpserts.push(
			db
				.insert(agentRunTools)
				.values(chunk.map((t) => ({ runId: id, ...t })))
				.onConflictDoUpdate({
					target: [agentRunTools.runId, agentRunTools.server, agentRunTools.tool],
					set: {
						calls: sql`${agentRunTools.calls} + excluded.calls`,
						failures: sql`${agentRunTools.failures} + excluded.failures`,
					},
				}),
		)
	}
	await db.batch([runUpdate, ...toolUpserts])
}

/** Closes runs whose agent went away without ending them, and drops runs past retention. */
export async function tidyAgentRuns(db: Db, now: number) {
	await db.batch([
		db
			.update(agentRuns)
			.set({ status: 'interrupted', endedAt: agentRuns.updatedAt })
			.where(
				and(eq(agentRuns.status, 'running'), lt(agentRuns.updatedAt, new Date(now - RUN_STALE_MS))),
			),
		db.delete(agentRuns).where(lt(agentRuns.startedAt, new Date(now - RUN_RETENTION_MS))),
	])
}
