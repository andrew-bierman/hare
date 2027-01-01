// The dashboard's activity sections. Each takes plain data, so tests render them without a server.
import type { Activity, ActivityRun } from '@hare/definition'
import {
	CalendarClockIcon,
	CircleAlertIcon,
	CircleCheckIcon,
	CircleSlashIcon,
	type LucideIcon,
	SearchIcon,
	UnplugIcon,
	WebhookIcon,
} from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import {
	AgentLink,
	Ago,
	Elapsed,
	Failures,
	Quiet,
	Row,
	Rows,
	Section,
} from '@/components/activity-card-primitives'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import {
	type ActivityStatItem,
	type AgentListItem,
	areAgentListsEqual,
	buildActivityStats,
	formatDuration,
	formatRecentRunDetail,
	formatTriggerDetail,
	plural,
	TRIGGER_LABELS,
} from '@/lib/activity'
import { toolTitle } from '@/lib/chat-view'
import {
	countFailingTools,
	countRecentRunsByStatus,
	extractRecentRunTriggers,
	filterAndSortHomeAgents,
	filterRecentRuns,
	filterToolUse,
	type HomeAgentSort,
	mergeFailedRuns,
	type RecentRunStatusFilter,
	type RecentRunTriggerFilter,
} from '@/lib/home-dashboard'

import { type ModelLabelMap, modelLabel } from '@/lib/model-labels'

const EMPTY_MODEL_LABELS: ModelLabelMap = new Map()

const LiveRunRow = memo(function LiveRunRow({ run, label }: { run: ActivityRun; label: string }) {
	return (
		<Row
			title={<AgentLink agentId={run.agentId} agentName={run.agentName} />}
			detail={
				<>
					{TRIGGER_LABELS[run.trigger]} · <span title={run.model}>{label}</span>
				</>
			}
			value={<Elapsed since={run.startedAt} />}
			note={plural(run.toolCalls, 'tool call')}
		/>
	)
})

export const LiveRuns = memo(function LiveRuns({
	runs,
	modelLabels = EMPTY_MODEL_LABELS,
}: {
	runs: ActivityRun[]
	modelLabels?: ModelLabelMap
}) {
	return (
		<Section
			title="Running now"
			action={
				runs.length > 0 ? (
					<Badge>
						<Spinner aria-hidden="true" />
						{runs.length} live
					</Badge>
				) : null
			}
		>
			{runs.length === 0 ? (
				<Quiet>Nothing is running. New runs show up here as they start.</Quiet>
			) : (
				<Rows>
					{runs.map((run) => (
						<LiveRunRow key={run.id} run={run} label={modelLabel(modelLabels, run.model)} />
					))}
				</Rows>
			)}
		</Section>
	)
})

const StatTile = memo(function StatTile({ label, value, note }: ActivityStatItem) {
	return (
		<div className="bg-card p-4 last:col-span-2 @2xl/main:last:col-span-1">
			<dt className="text-sm text-muted-foreground">{label}</dt>
			<dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
			<dd className="text-sm text-muted-foreground">{note}</dd>
		</div>
	)
})

export const ActivityStats = memo(function ActivityStats({
	totals,
}: {
	totals: Activity['totals']
}) {
	const stats = useMemo(() => buildActivityStats(totals), [totals])
	return (
		<dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border @2xl/main:grid-cols-5">
			{stats.map((stat) => (
				<StatTile key={stat.label} label={stat.label} value={stat.value} note={stat.note} />
			))}
		</dl>
	)
})

const STATUS_ICONS: Record<ActivityRun['status'], { icon: LucideIcon; className: string }> = {
	running: { icon: CircleSlashIcon, className: 'text-muted-foreground' },
	completed: { icon: CircleCheckIcon, className: 'text-muted-foreground' },
	error: { icon: CircleAlertIcon, className: 'text-destructive' },
	aborted: { icon: CircleSlashIcon, className: 'text-muted-foreground' },
	interrupted: { icon: UnplugIcon, className: 'text-destructive' },
}

const RecentRunRow = memo(function RecentRunRow({ run }: { run: ActivityRun }) {
	const { icon: Icon, className } = STATUS_ICONS[run.status]
	return (
		<Row
			icon={<Icon aria-hidden="true" className={`size-4 shrink-0 ${className}`} />}
			title={<AgentLink agentId={run.agentId} agentName={run.agentName} />}
			detail={formatRecentRunDetail(run)}
			value={run.durationMs === null ? '—' : formatDuration(run.durationMs)}
			note={<Ago at={run.startedAt} />}
		/>
	)
})

export const RecentRuns = memo(function RecentRuns({
	runs,
	failures,
	failedTotal,
}: {
	runs: ActivityRun[]
	/** The latest failures in the window, which reach further back than `runs`. */
	failures: ActivityRun[]
	/** Every failure in the window, listed or not. */
	failedTotal: number
}) {
	const [status, setStatus] = useState<RecentRunStatusFilter>('all')
	const [trigger, setTrigger] = useState<RecentRunTriggerFilter>('all')
	const counts = useMemo(() => countRecentRunsByStatus(runs), [runs])
	const failedRuns = useMemo(() => mergeFailedRuns({ recent: runs, failures }), [runs, failures])
	const failedCount = failedTotal + failedRuns.length - failures.length
	const triggers = useMemo(
		() => extractRecentRunTriggers([...runs, ...failedRuns]),
		[runs, failedRuns],
	)
	const filtered = useMemo(
		() => filterRecentRuns(status === 'failed' ? failedRuns : runs, { status, trigger }),
		[runs, failedRuns, status, trigger],
	)
	const showFilters = failedCount > 0 || counts.stopped > 0 || triggers.length > 1
	const hasActiveFilter = status !== 'all' || trigger !== 'all'
	const statusOptions: Array<readonly [RecentRunStatusFilter, string]> = [
		['all', `Latest (${counts.all})`],
		['completed', `Completed (${counts.completed})`],
	]
	if (failedCount > 0) statusOptions.push(['failed', `Failed (${failedCount})`])
	if (counts.stopped > 0) statusOptions.push(['stopped', `Stopped (${counts.stopped})`])

	return (
		<Section
			title="Recent runs"
			description={status === 'failed' ? 'The latest failures' : 'How the latest runs ended'}
		>
			{runs.length === 0 ? (
				<Quiet>No finished runs yet.</Quiet>
			) : (
				<div className="flex flex-col gap-3">
					{showFilters ? (
						<div
							className="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label="Filter recent runs"
						>
							{statusOptions.map(([value, label]) => (
								<Button
									key={value}
									type="button"
									size="xs"
									variant={status === value ? 'secondary' : 'outline'}
									aria-pressed={status === value}
									onClick={() => setStatus(value)}
								>
									{label}
								</Button>
							))}
							{triggers.length > 1
								? triggers.map((kind) => (
										<Button
											key={kind}
											type="button"
											size="xs"
											variant={trigger === kind ? 'secondary' : 'ghost'}
											aria-pressed={trigger === kind}
											onClick={() => setTrigger((prev) => (prev === kind ? 'all' : kind))}
										>
											{TRIGGER_LABELS[kind]}
										</Button>
									))
								: null}
						</div>
					) : null}
					{filtered.length === 0 ? (
						<div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
							<span>No runs match the current filter.</span>
							{hasActiveFilter ? (
								<Button
									type="button"
									size="xs"
									variant="outline"
									onClick={() => {
										setStatus('all')
										setTrigger('all')
									}}
								>
									Clear filters
								</Button>
							) : null}
						</div>
					) : (
						<Rows>
							{filtered.map((run) => (
								<RecentRunRow key={run.id} run={run} />
							))}
						</Rows>
					)}
					{status === 'failed' && failedCount > failedRuns.length ? (
						<p className="text-sm text-muted-foreground">
							Covers the latest {failedRuns.length} of {failedCount} failures.
						</p>
					) : null}
				</div>
			)}
		</Section>
	)
})

const TopAgentRow = memo(function TopAgentRow({ agent }: { agent: Activity['topAgents'][number] }) {
	return (
		<Row
			title={<AgentLink agentId={agent.agentId} agentName={agent.agentName} />}
			detail={
				<>
					{plural(agent.tokens, 'token')} · <Ago at={agent.lastRunAt} />
				</>
			}
			value={plural(agent.runs, 'run')}
			note={<Failures failed={agent.failed} total={agent.runs} />}
		/>
	)
})

export const TopAgents = memo(function TopAgents({ agents }: { agents: Activity['topAgents'] }) {
	return (
		<Section title="Top agents" description="By runs started">
			{agents.length === 0 ? (
				<Quiet>No runs in this period.</Quiet>
			) : (
				<Rows>
					{agents.map((agent) => (
						<TopAgentRow key={agent.agentId} agent={agent} />
					))}
				</Rows>
			)}
		</Section>
	)
})

const ToolUseRow = memo(function ToolUseRow({ tool }: { tool: Activity['tools'][number] }) {
	return (
		<Row
			title={toolTitle(tool.tool)}
			detail={tool.server ? `MCP · ${tool.server}` : 'Built in'}
			value={plural(tool.calls, 'call')}
			note={<Failures failed={tool.failures} total={tool.calls} />}
		/>
	)
})

export const ToolUse = memo(function ToolUse({ tools }: { tools: Activity['tools'] }) {
	const [failuresOnly, setFailuresOnly] = useState(false)
	const failingCount = useMemo(() => countFailingTools(tools), [tools])
	const activeFailuresOnly = failuresOnly && failingCount > 0
	const visibleTools = useMemo(
		() => filterToolUse(tools, activeFailuresOnly),
		[tools, activeFailuresOnly],
	)

	return (
		<Section
			title="Tools and MCP"
			description="Most used, with failure rates"
			action={
				failingCount > 0 ? (
					<Button
						type="button"
						size="xs"
						variant={activeFailuresOnly ? 'destructive' : 'outline'}
						aria-pressed={activeFailuresOnly}
						onClick={() => setFailuresOnly((prev) => !prev)}
					>
						Failures ({failingCount})
					</Button>
				) : null
			}
		>
			{visibleTools.length === 0 ? (
				<Quiet>No tool calls in this period.</Quiet>
			) : (
				<Rows>
					{visibleTools.map((tool) => (
						<ToolUseRow key={`${tool.server ?? ''}/${tool.tool}`} tool={tool} />
					))}
				</Rows>
			)}
		</Section>
	)
})

const TriggerRow = memo(function TriggerRow({
	trigger,
}: {
	trigger: Activity['triggers'][number]
}) {
	const Icon = trigger.kind === 'schedule' ? CalendarClockIcon : WebhookIcon
	return (
		<Row
			icon={<Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
			title={<AgentLink agentId={trigger.agentId} agentName={trigger.agentName} />}
			detail={formatTriggerDetail(trigger)}
			value={plural(trigger.runs, 'run')}
			note={
				trigger.failed > 0 ? (
					<Failures failed={trigger.failed} total={trigger.runs} />
				) : trigger.lastRunAt === null ? (
					'No runs'
				) : (
					<Ago at={trigger.lastRunAt} />
				)
			}
		/>
	)
})

export const Triggers = memo(function Triggers({ triggers }: { triggers: Activity['triggers'] }) {
	return (
		<Section title="Schedules and webhooks" description="Runs that started on their own">
			{triggers.length === 0 ? (
				<Quiet>No webhooks, and no schedule has run in this period.</Quiet>
			) : (
				<Rows>
					{triggers.map((trigger) => (
						<TriggerRow key={`${trigger.agentId}/${trigger.kind}`} trigger={trigger} />
					))}
				</Rows>
			)}
		</Section>
	)
})

const AgentListRow = memo(function AgentListRow({
	id,
	name,
	modelLabel,
	lastActivityMs,
}: AgentListItem) {
	return (
		<Row
			title={<AgentLink agentId={id} agentName={name} />}
			detail={modelLabel}
			note={lastActivityMs === null ? null : <Ago at={lastActivityMs} />}
		/>
	)
})

function areAgentListPropsEqual(
	prev: { agents: readonly AgentListItem[] },
	next: { agents: readonly AgentListItem[] },
): boolean {
	return areAgentListsEqual(prev.agents, next.agents)
}

/** The org's agents, as a list that reads the same on a phone and a desktop. */
export const AgentList = memo(function AgentList({ agents }: { agents: readonly AgentListItem[] }) {
	const [query, setQuery] = useState('')
	const [sort, setSort] = useState<HomeAgentSort>('recent')
	const showControls = agents.length >= 6
	const visibleAgents = useMemo(
		() => (showControls ? filterAndSortHomeAgents(agents, { query, sort }) : agents),
		[agents, query, showControls, sort],
	)

	return (
		<Section
			title="Agents"
			description="Open an agent to chat"
			action={
				showControls ? (
					<Button
						type="button"
						size="xs"
						variant="outline"
						onClick={() => setSort((prev) => (prev === 'recent' ? 'name' : 'recent'))}
					>
						{sort === 'recent' ? 'Sort: Recent' : 'Sort: A–Z'}
					</Button>
				) : null
			}
		>
			{showControls ? (
				<div className="mb-3 relative">
					<SearchIcon
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Filter agents by name or model…"
						aria-label="Filter agents"
						className="h-8 pl-8 text-sm"
					/>
				</div>
			) : null}
			{visibleAgents.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
					<span>No agents match &ldquo;{query.trim()}&rdquo;.</span>
					<Button type="button" size="xs" variant="outline" onClick={() => setQuery('')}>
						Clear filter
					</Button>
				</div>
			) : (
				<Rows>
					{visibleAgents.map((agent) => (
						<AgentListRow
							key={agent.id}
							id={agent.id}
							name={agent.name}
							modelLabel={agent.modelLabel}
							lastActivityMs={agent.lastActivityMs}
						/>
					))}
				</Rows>
			)}
		</Section>
	)
}, areAgentListPropsEqual)
