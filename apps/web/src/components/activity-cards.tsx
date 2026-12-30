// The dashboard's activity sections. Each takes plain data, so tests render them without a server.
import type { Activity, ActivityRun } from '@hare/definition'
import { Link } from '@tanstack/react-router'
import {
	CalendarClockIcon,
	CircleAlertIcon,
	CircleCheckIcon,
	CircleSlashIcon,
	type LucideIcon,
	UnplugIcon,
	WebhookIcon,
} from 'lucide-react'
import { memo, type ReactNode, useMemo, useSyncExternalStore } from 'react'
import { Badge } from '@/components/ui/badge'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import {
	type ActivityStatItem,
	type AgentListItem,
	areAgentListsEqual,
	buildActivityStats,
	formatAgo,
	formatDuration,
	formatElapsed,
	formatRate,
	formatRecentRunDetail,
	formatTriggerDetail,
	plural,
	TRIGGER_LABELS,
} from '@/lib/activity'
import { toolTitle } from '@/lib/chat-view'
import { formatUtcDateTime } from '@/lib/local-time'
import { getSecondTickerSnapshot, subscribeSecondTicker } from '@/lib/tool-call-summary'

const getElapsedServerSnapshot = (): string | null => null

/**
 * Relative timestamp backed by the shared 1s ticker via `useSyncExternalStore`.
 * Renders deterministic UTC during SSR/hydration and skips re-renders until the label changes.
 */
const Ago = memo(function Ago({ at }: { at: number }) {
	const utc = formatUtcDateTime(at)
	const label = useSyncExternalStore(
		subscribeSecondTicker,
		() => formatAgo(at, getSecondTickerSnapshot()),
		() => utc,
	)
	return (
		<time dateTime={new Date(at).toISOString()} title={utc}>
			{label}
		</time>
	)
})

/**
 * Live elapsed counter backed by the shared 1s ticker via `useSyncExternalStore`.
 * Returns null until hydrated so server and client markup match.
 */
const Elapsed = memo(function Elapsed({ since }: { since: number }) {
	const label = useSyncExternalStore(
		subscribeSecondTicker,
		() => formatElapsed(since, getSecondTickerSnapshot()),
		getElapsedServerSnapshot,
	)
	if (label === null) return null
	return <span>{label}</span>
})

function Section({
	title,
	description,
	action,
	children,
}: {
	title: string
	description?: string
	action?: ReactNode
	children: ReactNode
}) {
	return (
		<Card role="region" aria-label={title}>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				{description ? <CardDescription>{description}</CardDescription> : null}
				{action ? <CardAction>{action}</CardAction> : null}
			</CardHeader>
			<CardContent>{children}</CardContent>
		</Card>
	)
}

const Rows = ({ children }: { children: ReactNode }) => (
	<ul className="-my-2.5 divide-y">{children}</ul>
)

/** One line of a section: what it is, a muted line under it, and a figure at the end. */
function Row({
	icon,
	title,
	detail,
	value,
	note,
}: {
	icon?: ReactNode
	title: ReactNode
	detail: ReactNode
	value?: ReactNode
	note?: ReactNode
}) {
	const hasValue = value !== undefined && value !== null
	const hasNote = note !== undefined && note !== null
	return (
		<li className="flex items-center gap-3 py-2.5 text-sm">
			{icon}
			<div className="min-w-0 flex-1">
				<div className="truncate font-medium">{title}</div>
				<div className="truncate text-muted-foreground">{detail}</div>
			</div>
			{hasValue || hasNote ? (
				<div className="shrink-0 text-right tabular-nums">
					{hasValue ? <div>{value}</div> : null}
					{hasNote ? <div className="text-muted-foreground">{note}</div> : null}
				</div>
			) : null}
		</li>
	)
}

const AgentLink = memo(function AgentLink({
	agentId,
	agentName,
}: {
	agentId: string
	agentName: string
}) {
	return (
		<Link to="/chat/$agentId" params={{ agentId }} className="hover:underline">
			{agentName}
		</Link>
	)
})

const Quiet = ({ children }: { children: ReactNode }) => (
	<p className="text-sm text-muted-foreground">{children}</p>
)

/** Failures as text, red only when there are some. */
const Failures = memo(function Failures({ failed, total }: { failed: number; total: number }) {
	return failed > 0 ? (
		<span className="text-destructive">{formatRate(failed, total)} failed</span>
	) : (
		<>No failures</>
	)
})

const LiveRunRow = memo(function LiveRunRow({ run }: { run: ActivityRun }) {
	return (
		<Row
			title={<AgentLink agentId={run.agentId} agentName={run.agentName} />}
			detail={`${TRIGGER_LABELS[run.trigger]} · ${run.model}`}
			value={<Elapsed since={run.startedAt} />}
			note={plural(run.toolCalls, 'tool call')}
		/>
	)
})

export const LiveRuns = memo(function LiveRuns({ runs }: { runs: ActivityRun[] }) {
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
						<LiveRunRow key={run.id} run={run} />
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

export const RecentRuns = memo(function RecentRuns({ runs }: { runs: ActivityRun[] }) {
	return (
		<Section title="Recent runs" description="How the latest runs ended">
			{runs.length === 0 ? (
				<Quiet>No finished runs yet.</Quiet>
			) : (
				<Rows>
					{runs.map((run) => (
						<RecentRunRow key={run.id} run={run} />
					))}
				</Rows>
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
	return (
		<Section title="Tools and MCP" description="Most used, with failure rates">
			{tools.length === 0 ? (
				<Quiet>No tool calls in this period.</Quiet>
			) : (
				<Rows>
					{tools.map((tool) => (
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
	return (
		<Section title="Agents" description="Open an agent to chat">
			<Rows>
				{agents.map((agent) => (
					<AgentListRow
						key={agent.id}
						id={agent.id}
						name={agent.name}
						modelLabel={agent.modelLabel}
						lastActivityMs={agent.lastActivityMs}
					/>
				))}
			</Rows>
		</Section>
	)
}, areAgentListPropsEqual)
