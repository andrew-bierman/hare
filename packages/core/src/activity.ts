// What an organization's agents are doing and how it went, read from the `agent_runs` mirror in D1.
import { RUN_STALE_MS, spendTimeZone } from '@hare/data'
import {
	agentRuns,
	agentRunTools,
	agents,
	agentWebhookEndpoints,
	orgBilling,
} from '@hare/data/schema'
import { type Activity, type ActivityRun, apiV1Activity } from '@hare/definition'
import { dayKey, nextDayStart, recentDays, type RunStatus } from '@hare/kit/browser'
import { and, count, desc, eq, gte, inArray, max, ne, sql, sum } from 'drizzle-orm'
import { defineOperation, OperationError } from './operation'
import { ActivityInput } from './schemas'

const LIVE_LIMIT = 20
const RECENT_LIMIT = 10
const FAILURES_LIMIT = 20
const TOP_AGENTS = 5
const TOP_TOOLS = 8
/** 15-minute buckets align with every timezone's midnight and keep row counts bounded. */
const BUCKET_MS = 900_000
const DAY_MS = 86_400_000

const FAILED: readonly RunStatus[] = ['error', 'interrupted']

const runFields = {
	id: agentRuns.id,
	agentId: agentRuns.agentId,
	agentName: agents.name,
	trigger: agentRuns.trigger,
	status: agentRuns.status,
	model: agentRuns.model,
	startedAt: agentRuns.startedAt,
	endedAt: agentRuns.endedAt,
	inputTokens: agentRuns.inputTokens,
	outputTokens: agentRuns.outputTokens,
	toolCalls: agentRuns.toolCalls,
	toolFailures: agentRuns.toolFailures,
}

interface RunRow extends Omit<ActivityRun, 'startedAt' | 'endedAt' | 'durationMs' | 'tokens'> {
	startedAt: Date
	endedAt: Date | null
	inputTokens: number
	outputTokens: number
}

function toRun({ inputTokens, outputTokens, startedAt, endedAt, ...row }: RunRow): ActivityRun {
	return {
		...row,
		startedAt: startedAt.getTime(),
		endedAt: endedAt?.getTime() ?? null,
		durationMs: endedAt ? Math.max(0, endedAt.getTime() - startedAt.getTime()) : null,
		tokens: inputTokens + outputTokens,
	}
}

export const getActivityOp = defineOperation({
	name: 'getActivity',
	summary: 'Get live runs, recent outcomes, failed runs, busiest agents, tool use, and triggers',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/activity' },
	input: ActivityInput,
	output: apiV1Activity,
	run: async (ctx, input): Promise<Activity> => {
		const { db, org } = ctx
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const now = ctx.now ? ctx.now() : Date.now()
		const inOrg = eq(agentRuns.organizationId, org.id)
		const [[billing], live, recent, endpoints] = await db.batch([
			db
				.select({ timezone: orgBilling.timezone })
				.from(orgBilling)
				.where(eq(orgBilling.organizationId, org.id))
				.limit(1),
			db
				.select(runFields)
				.from(agentRuns)
				.innerJoin(agents, eq(agents.id, agentRuns.agentId))
				.where(
					and(
						inOrg,
						eq(agentRuns.status, 'running'),
						gte(agentRuns.updatedAt, new Date(now - RUN_STALE_MS)),
					),
				)
				.orderBy(desc(agentRuns.startedAt))
				.limit(LIVE_LIMIT),
			db
				.select(runFields)
				.from(agentRuns)
				.innerJoin(agents, eq(agents.id, agentRuns.agentId))
				.where(and(inOrg, ne(agentRuns.status, 'running')))
				.orderBy(desc(agentRuns.startedAt))
				.limit(RECENT_LIMIT),
			db
				.select({
					agentId: agentWebhookEndpoints.agentId,
					agentName: agents.name,
					enabled: agentWebhookEndpoints.enabled,
					lastStatus: agentWebhookEndpoints.lastStatus,
					lastReceivedAt: agentWebhookEndpoints.lastReceivedAt,
				})
				.from(agentWebhookEndpoints)
				.innerJoin(agents, eq(agents.id, agentWebhookEndpoints.agentId))
				.where(eq(agentWebhookEndpoints.organizationId, org.id)),
		])
		const timeZone = spendTimeZone(billing?.timezone)
		const { days, start } = recentDays({ now, timeZone, count: input.days })

		const inWindow = and(inOrg, gte(agentRuns.startedAt, new Date(start)))
		const failedRuns = sql<number>`sum(${inArray(agentRuns.status, [...FAILED])})`
		const tokens = sql<number>`sum(${agentRuns.inputTokens} + ${agentRuns.outputTokens})`
		const bucket = sql<number>`cast(${agentRuns.startedAt} / ${sql.raw(String(BUCKET_MS))} as integer)`
		const completedRanked = db.$with('completed_ranked').as(
			db
				.select({
					duration: sql<number>`${agentRuns.endedAt} - ${agentRuns.startedAt}`.as('duration'),
					rn: sql<number>`row_number() over (order by ${agentRuns.endedAt} - ${agentRuns.startedAt})`.as(
						'rn',
					),
					cnt: sql<number>`count(*) over ()`.as('cnt'),
				})
				.from(agentRuns)
				.where(and(inWindow, eq(agentRuns.status, 'completed'))),
		)

		const [byAgent, buckets, byTrigger, tools, [middle], failures] = await db.batch([
			db
				.select({
					agentId: agentRuns.agentId,
					agentName: agents.name,
					status: agentRuns.status,
					runs: count(),
					inputTokens: sum(agentRuns.inputTokens),
					outputTokens: sum(agentRuns.outputTokens),
					toolCalls: sum(agentRuns.toolCalls),
					toolFailures: sum(agentRuns.toolFailures),
					lastRunAt: max(agentRuns.startedAt),
				})
				.from(agentRuns)
				.innerJoin(agents, eq(agents.id, agentRuns.agentId))
				.where(inWindow)
				.groupBy(agentRuns.agentId, agents.name, agentRuns.status),
			db
				.select({ bucket, runs: count(), failed: failedRuns, tokens })
				.from(agentRuns)
				.where(inWindow)
				.groupBy(bucket),
			db
				.select({
					agentId: agentRuns.agentId,
					agentName: agents.name,
					trigger: agentRuns.trigger,
					runs: count(),
					failed: failedRuns,
					lastRunAt: max(agentRuns.startedAt),
				})
				.from(agentRuns)
				.innerJoin(agents, eq(agents.id, agentRuns.agentId))
				.where(and(inWindow, inArray(agentRuns.trigger, ['schedule', 'webhook'])))
				.groupBy(agentRuns.agentId, agents.name, agentRuns.trigger),
			db
				.select({
					tool: agentRunTools.tool,
					server: agentRunTools.server,
					calls: sum(agentRunTools.calls),
					failures: sum(agentRunTools.failures),
				})
				.from(agentRunTools)
				.innerJoin(agentRuns, eq(agentRuns.id, agentRunTools.runId))
				.where(inWindow)
				.groupBy(agentRunTools.server, agentRunTools.tool)
				.orderBy(desc(sum(agentRunTools.calls)), agentRunTools.tool)
				.limit(TOP_TOOLS),
			db
				.with(completedRanked)
				.select({ duration: completedRanked.duration })
				.from(completedRanked)
				.where(sql`${completedRanked.rn} = (${completedRanked.cnt} + 1) / 2`)
				.limit(1),
			db
				.select(runFields)
				.from(agentRuns)
				.innerJoin(agents, eq(agents.id, agentRuns.agentId))
				.where(and(inWindow, inArray(agentRuns.status, [...FAILED])))
				.orderBy(desc(agentRuns.startedAt))
				.limit(FAILURES_LIMIT),
		])

		const totals: Activity['totals'] = {
			runs: 0,
			completed: 0,
			failed: 0,
			stopped: 0,
			medianDurationMs: null,
			inputTokens: 0,
			outputTokens: 0,
			toolCalls: 0,
			toolFailures: 0,
		}
		const topAgents = new Map<string, Activity['topAgents'][number]>()
		for (const row of byAgent) {
			const failed = FAILED.includes(row.status) ? row.runs : 0
			if (row.status !== 'running') totals.runs += row.runs
			if (row.status === 'completed') totals.completed += row.runs
			if (row.status === 'aborted') totals.stopped += row.runs
			totals.failed += failed
			totals.inputTokens += Number(row.inputTokens)
			totals.outputTokens += Number(row.outputTokens)
			totals.toolCalls += Number(row.toolCalls)
			totals.toolFailures += Number(row.toolFailures)
			const agent = topAgents.get(row.agentId) ?? {
				agentId: row.agentId,
				agentName: row.agentName,
				runs: 0,
				failed: 0,
				tokens: 0,
				lastRunAt: 0,
			}
			agent.runs += row.runs
			agent.failed += failed
			agent.tokens += Number(row.inputTokens) + Number(row.outputTokens)
			agent.lastRunAt = Math.max(agent.lastRunAt, row.lastRunAt?.getTime() ?? 0)
			topAgents.set(row.agentId, agent)
		}
		if (totals.completed > 0 && middle) {
			totals.medianDurationMs = Math.max(0, Number(middle.duration))
		}

		const dailyList = days.map((date) => ({ date, runs: 0, failed: 0, tokens: 0 }))
		if (buckets.length > 0) {
			if (timeZone === 'UTC') {
				for (const row of buckets) {
					const idx = Math.floor((row.bucket * BUCKET_MS - start) / DAY_MS)
					const day = idx >= 0 && idx < dailyList.length ? dailyList[idx] : undefined
					if (!day) continue
					day.runs += row.runs
					day.failed += row.failed
					day.tokens += row.tokens
				}
			} else if (buckets.length <= days.length) {
				const daily = new Map(dailyList.map((entry) => [entry.date, entry]))
				for (const row of buckets) {
					const day = daily.get(dayKey(row.bucket * BUCKET_MS, timeZone))
					if (!day) continue
					day.runs += row.runs
					day.failed += row.failed
					day.tokens += row.tokens
				}
			} else {
				const dayStarts = new Array<number>(days.length + 1)
				let boundary = start
				dayStarts[0] = boundary
				for (let i = 0; i < days.length; i++) {
					boundary = nextDayStart(boundary, timeZone)
					dayStarts[i + 1] = boundary
				}
				const windowEnd = boundary
				for (const row of buckets) {
					const ms = row.bucket * BUCKET_MS
					if (ms < start || ms >= windowEnd) continue
					let lo = 0
					let hi = days.length - 1
					while (lo < hi) {
						const mid = (lo + hi + 1) >> 1
						if ((dayStarts[mid] ?? 0) <= ms) lo = mid
						else hi = mid - 1
					}
					const day = dailyList[lo]
					if (!day) continue
					day.runs += row.runs
					day.failed += row.failed
					day.tokens += row.tokens
				}
			}
		}

		const webhookRunsByAgent = new Map<string, (typeof byTrigger)[number]>()
		const scheduleTriggers: Array<{ at: number; trigger: Activity['triggers'][number] }> = []
		for (const row of byTrigger) {
			if (row.trigger === 'webhook') {
				webhookRunsByAgent.set(row.agentId, row)
			} else if (row.trigger === 'schedule') {
				scheduleTriggers.push({
					at: row.lastRunAt?.getTime() ?? 0,
					trigger: {
						agentId: row.agentId,
						agentName: row.agentName,
						kind: 'schedule' as const,
						runs: row.runs,
						failed: row.failed,
						lastRunAt: row.lastRunAt?.getTime() ?? null,
						enabled: null,
						lastDelivery: null,
					},
				})
			}
		}
		const triggers = [
			...scheduleTriggers,
			...endpoints.map((endpoint) => {
				const runs = webhookRunsByAgent.get(endpoint.agentId)
				const lastRunAt = runs?.lastRunAt?.getTime() ?? null
				return {
					at: Math.max(lastRunAt ?? 0, endpoint.lastReceivedAt?.getTime() ?? 0),
					trigger: {
						agentId: endpoint.agentId,
						agentName: endpoint.agentName,
						kind: 'webhook' as const,
						runs: runs?.runs ?? 0,
						failed: runs?.failed ?? 0,
						lastRunAt,
						enabled: endpoint.enabled,
						lastDelivery: endpoint.lastStatus,
					},
				}
			}),
		]
			.sort((a, b) => b.at - a.at)
			.map((entry) => entry.trigger)

		return {
			timeZone,
			days: days.length,
			live: live.map(toRun),
			recent: recent.map(toRun),
			failures: failures.map(toRun),
			totals,
			topAgents: [...topAgents.values()]
				.sort((a, b) => b.runs - a.runs || b.lastRunAt - a.lastRunAt)
				.slice(0, TOP_AGENTS),
			tools: tools.map((row) => ({
				tool: row.tool,
				server: row.server || null,
				calls: Number(row.calls),
				failures: Number(row.failures),
			})),
			triggers,
			daily: dailyList,
		}
	},
})
