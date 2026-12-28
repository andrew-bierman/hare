import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { formatMicroUsd } from '@hare/kit/browser'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ActivityIcon, ChevronRightIcon } from 'lucide-react'
import { useState } from 'react'
import {
	ActivityStats,
	AgentList,
	LiveRuns,
	RecentRuns,
	ToolUse,
	TopAgents,
	Triggers,
} from '@/components/activity-cards'
import { DailyBarChart } from '@/components/daily-bar-chart'
import { LoadError } from '@/components/load-error'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { NoAgentsEmpty } from '@/components/no-agents-empty'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
	ACTIVITY_RANGES,
	type ActivityRange,
	activityQuery,
	formatCount,
	isBilled,
	plural,
} from '@/lib/activity'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { useActivityRunsWithAgents, useAgentsLive } from '@/lib/db'
import { dailySpendQuery, usageSummaryQuery } from '@/lib/usage'

export function HomeDashboard({ orgId }: { orgId: string }) {
	const agents = useQuery(agentsQuery(orgId))
	const liveAgents = useAgentsLive(orgId)
	const liveActivityRuns = useActivityRunsWithAgents(orgId, 7)
	const options = useQuery(newAgentOptionsQuery(orgId))
	const daily = useQuery(dailySpendQuery(orgId))
	const activity = useQuery(activityQuery(orgId, 7))
	const agentList = liveAgents.data ?? agents.data?.agents ?? []
	const canCreate = agents.data ? AGENT_ADMIN_ROLES.includes(agents.data.role) : false

	const modelLabel = (id: string | null) =>
		(id && options.data?.models.find((m) => m.id === id)?.label) ?? id ?? 'No model'

	/** The later of the agent's last charge and its last run; a run on the org's own keys has no charge. */
	const lastActivity = (id: string) => {
		const latestRun = (liveActivityRuns.data ?? []).reduce(
			(max, run) => (run.agentId === id && run.startedAt > max ? run.startedAt : max),
			0,
		)
		return (
			Math.max(
				daily.data?.lastActivityByAgent[id] ?? 0,
				activity.data?.topAgents.find((agent) => agent.agentId === id)?.lastRunAt ?? 0,
				latestRun,
			) || null
		)
	}

	return (
		<>
			<SiteHeader title="Home">
				{canCreate && agentList.length > 0 ? <NewAgentDialog orgId={orgId} /> : null}
			</SiteHeader>
			<div className="@container/main flex flex-1 flex-col gap-4 p-4 lg:gap-6 lg:p-6">
				<DashboardMainSection
					orgId={orgId}
					agentsQueryResult={agents}
					agentItems={agentList.map((agent) => ({
						id: agent.id,
						name: agent.name,
						modelLabel: modelLabel(agent.modelId),
						lastActivityMs: lastActivity(agent.id),
					}))}
					canCreate={canCreate}
				/>
				<SpendSummary orgId={orgId} />
			</div>
		</>
	)
}

function DashboardMainSection({
	orgId,
	agentsQueryResult,
	agentItems,
	canCreate,
}: {
	orgId: string
	agentsQueryResult: ReturnType<
		typeof useQuery<Awaited<ReturnType<NonNullable<ReturnType<typeof agentsQuery>['queryFn']>>>>
	>
	agentItems: Array<{
		id: string
		name: string
		modelLabel: string
		lastActivityMs: number | null
	}>
	canCreate: boolean
}) {
	if (agentsQueryResult.error) {
		return <LoadError title="Could not load dashboard" query={agentsQueryResult} />
	}
	if (!agentsQueryResult.data) {
		return <Skeleton className="h-40 w-full" />
	}
	if (agentItems.length === 0) {
		return <NoAgentsEmpty orgId={orgId} canCreate={canCreate} />
	}
	return (
		<>
			<ActivityOverview key={orgId} orgId={orgId} />
			<AgentList agents={agentItems} />
		</>
	)
}

function ActivityOverview({ orgId }: { orgId: string }) {
	const [days, setDays] = useState<ActivityRange>(7)
	const activity = useQuery({
		...activityQuery(orgId, days),
		placeholderData: keepPreviousData,
	})
	const { data, error } = activity

	if (!data) {
		if (!error) return <Skeleton className="h-64 w-full" />
		return <LoadError title="Could not load activity" query={activity} />
	}

	if (data.live.length === 0 && data.recent.length === 0 && data.triggers.length === 0) {
		return (
			<Empty className="border border-dashed">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<ActivityIcon />
					</EmptyMedia>
					<EmptyTitle>No runs yet</EmptyTitle>
					<EmptyDescription>
						Chat with an agent, or give it a schedule or webhook. Its runs, outcomes and tool use
						show up here.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		)
	}

	return (
		<>
			<LiveRuns runs={data.live} />
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-base font-medium">Activity</h2>
				<ToggleGroup
					type="single"
					variant="outline"
					size="sm"
					aria-label="Time range"
					value={String(days)}
					onValueChange={(value) => {
						const range = ACTIVITY_RANGES.find((r) => String(r) === value)
						if (range) setDays(range)
					}}
				>
					{ACTIVITY_RANGES.map((range) => (
						<ToggleGroupItem key={range} value={String(range)}>
							{range} days
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			</div>
			<ActivityStats totals={data.totals} />
			<div className="grid items-start gap-4 lg:gap-6 @4xl/main:grid-cols-2">
				<RecentRuns runs={data.recent} />
				<div className="grid gap-4 lg:gap-6">
					<TopAgents agents={data.topAgents} />
					<Triggers triggers={data.triggers} />
				</div>
				<ToolUse tools={data.tools} />
				<DailyBarChart
					title="Token activity"
					description={`${formatCount(data.totals.inputTokens)} in · ${formatCount(data.totals.outputTokens)} out (${data.timeZone} days)`}
					valueName="Tokens"
					data={data.daily.map((day) => ({
						date: day.date,
						value: day.tokens,
						label: plural(day.tokens, 'token'),
						note: plural(day.runs, 'run'),
					}))}
					formatTick={formatCount}
				/>
			</div>
		</>
	)
}

/** One line of billing, left out when the org runs on its own keys and pays Hare nothing. */
function SpendSummary({ orgId }: { orgId: string }) {
	const { data: summary } = useQuery(usageSummaryQuery(orgId))
	const { data: daily } = useQuery(dailySpendQuery(orgId))
	if (!summary || !daily) return null
	const recentSpendMicroUsd = daily.days.reduce((total, day) => total + day.spendMicroUsd, 0)
	if (!isBilled({ ...summary, recentSpendMicroUsd })) return null
	const cap = summary.dailyCapMicroUsd
	return (
		<Link
			to="/usage"
			className="flex items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-3 text-sm text-muted-foreground transition-colors hover:bg-muted"
		>
			<span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
				<span className="font-medium text-foreground">Spend</span>
				{summary.status === 'suspended' ? <Badge variant="destructive">Suspended</Badge> : null}
				<span>
					{formatMicroUsd(summary.todayOrgSpendMicroUsd)} today
					{cap === null ? '' : ` of ${formatMicroUsd(cap)}`}
				</span>
				<span>{formatMicroUsd(recentSpendMicroUsd)} in 30 days</span>
				{summary.mode === 'hosted' ? (
					<span>{formatMicroUsd(summary.balanceMicroUsd)} balance</span>
				) : null}
			</span>
			<ChevronRightIcon aria-hidden="true" className="size-4 shrink-0" />
		</Link>
	)
}
