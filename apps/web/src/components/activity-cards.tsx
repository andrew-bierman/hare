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
import { type ReactNode, useSyncExternalStore } from 'react'
import { formatUtcDateTime, useHydrated } from '@/lib/local-time'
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
	DELIVERY_LABELS,
	formatAgo,
	formatCount,
	formatDuration,
	formatRate,
	plural,
	STATUS_LABELS,
	successRate,
	TRIGGER_LABELS,
} from '@/lib/activity'
import { toolTitle } from '@/lib/chat-view'

interface Ticker {
	now: number
	listeners: Set<() => void>
	timer: ReturnType<typeof setInterval> | null
}

const tickers = new Map<number, Ticker>()

function getTicker(everyMs: number): Ticker {
	let ticker = tickers.get(everyMs)
	if (!ticker) {
		ticker = { now: Date.now(), listeners: new Set(), timer: null }
		tickers.set(everyMs, ticker)
	}
	return ticker
}

/**
 * Shared module-level clock (`useSyncExternalStore`) so N `Ago`/`Elapsed` rows share one timer
 * per interval instead of each mounting its own `setInterval`. Returns null until hydrated.
 */
function useNow(everyMs: number): number | null {
	const hydrated = useHydrated()
	const now = useSyncExternalStore(
		(onStoreChange) => {
			const ticker = getTicker(everyMs)
			ticker.listeners.add(onStoreChange)
			if (ticker.timer === null) {
				ticker.now = Date.now()
				ticker.timer = setInterval(() => {
					ticker.now = Date.now()
					for (const listener of ticker.listeners) listener()
				}, everyMs)
			}
			return () => {
				ticker.listeners.delete(onStoreChange)
				if (ticker.listeners.size === 0 && ticker.timer !== null) {
					clearInterval(ticker.timer)
					ticker.timer = null
				}
			}
		},
		() => getTicker(everyMs).now,
		() => 0,
	)
	return hydrated ? now : null
}

function Ago({ at }: { at: number }) {
	const now = useNow(30_000)
	return (
		<time dateTime={new Date(at).toISOString()} title={formatUtcDateTime(at)}>
			{now === null ? formatUtcDateTime(at) : formatAgo(at, now)}
		</time>
	)
}

function Elapsed({ since }: { since: number }) {
	const now = useNow(1_000)
	if (now === null) return null
	const seconds = Math.max(0, Math.floor((now - since) / 1_000))
	return <span>{seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1_000)}</span>
}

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
	return (
		<li className="flex items-center gap-3 py-2.5 text-sm">
			{icon}
			<div className="min-w-0 flex-1">
				<div className="truncate font-medium">{title}</div>
				<div className="truncate text-muted-foreground">{detail}</div>
			</div>
			<div className="shrink-0 text-right tabular-nums">
				<div>{value}</div>
				<div className="text-muted-foreground">{note}</div>
			</div>
		</li>
	)
}

const AgentLink = ({ agentId, agentName }: { agentId: string; agentName: string }) => (
	<Link to="/chat/$agentId" params={{ agentId }} className="hover:underline">
		{agentName}
	</Link>
)

const Quiet = ({ children }: { children: ReactNode }) => (
	<p className="text-sm text-muted-foreground">{children}</p>
)

/** Failures as text, red only when there are some. */
const Failures = ({ failed, total }: { failed: number; total: number }) =>
	failed > 0 ? (
		<span className="text-destructive">{formatRate(failed, total)} failed</span>
	) : (
		<>No failures</>
	)

export function LiveRuns({ runs }: { runs: ActivityRun[] }) {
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
						<Row
							key={run.id}
							title={<AgentLink {...run} />}
							detail={`${TRIGGER_LABELS[run.trigger]} · ${run.model}`}
							value={<Elapsed since={run.startedAt} />}
							note={plural(run.toolCalls, 'tool call')}
						/>
					))}
				</Rows>
			)}
		</Section>
	)
}

export function ActivityStats({ totals }: { totals: Activity['totals'] }) {
	const toolFailureRate = formatRate(totals.toolFailures, totals.toolCalls)
	const stats = [
		{
			label: 'Runs',
			value: formatCount(totals.runs),
			note: totals.stopped > 0 ? `${formatCount(totals.stopped)} stopped` : 'Finished',
		},
		{
			label: 'Success rate',
			value: successRate(totals) ?? '—',
			note: `${formatCount(totals.failed)} failed`,
		},
		{
			label: 'Median duration',
			value: totals.medianDurationMs === null ? '—' : formatDuration(totals.medianDurationMs),
			note: 'Completed runs',
		},
		{
			label: 'Tokens',
			value: formatCount(totals.inputTokens + totals.outputTokens),
			note: `${formatCount(totals.outputTokens)} output`,
		},
		{
			label: 'Tool failures',
			value: toolFailureRate ?? '—',
			note: `of ${plural(totals.toolCalls, 'call')}`,
		},
	]
	return (
		<dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border @2xl/main:grid-cols-5">
			{stats.map((stat) => (
				<div key={stat.label} className="bg-card p-4 last:col-span-2 @2xl/main:last:col-span-1">
					<dt className="text-sm text-muted-foreground">{stat.label}</dt>
					<dd className="mt-1 text-2xl font-semibold tabular-nums">{stat.value}</dd>
					<dd className="text-sm text-muted-foreground">{stat.note}</dd>
				</div>
			))}
		</dl>
	)
}

const STATUS_ICONS: Record<ActivityRun['status'], { icon: LucideIcon; className: string }> = {
	running: { icon: CircleSlashIcon, className: 'text-muted-foreground' },
	completed: { icon: CircleCheckIcon, className: 'text-muted-foreground' },
	error: { icon: CircleAlertIcon, className: 'text-destructive' },
	aborted: { icon: CircleSlashIcon, className: 'text-muted-foreground' },
	interrupted: { icon: UnplugIcon, className: 'text-destructive' },
}

export function RecentRuns({ runs }: { runs: ActivityRun[] }) {
	return (
		<Section title="Recent runs" description="How the latest runs ended">
			{runs.length === 0 ? (
				<Quiet>No finished runs yet.</Quiet>
			) : (
				<Rows>
					{runs.map((run) => {
						const { icon: Icon, className } = STATUS_ICONS[run.status]
						return (
							<Row
								key={run.id}
								icon={<Icon aria-hidden="true" className={`size-4 shrink-0 ${className}`} />}
								title={<AgentLink {...run} />}
								detail={[
									STATUS_LABELS[run.status],
									TRIGGER_LABELS[run.trigger],
									run.toolCalls > 0 && plural(run.toolCalls, 'tool call'),
								]
									.filter(Boolean)
									.join(' · ')}
								value={run.durationMs === null ? '—' : formatDuration(run.durationMs)}
								note={<Ago at={run.startedAt} />}
							/>
						)
					})}
				</Rows>
			)}
		</Section>
	)
}

export function TopAgents({ agents }: { agents: Activity['topAgents'] }) {
	return (
		<Section title="Top agents" description="By runs started">
			{agents.length === 0 ? (
				<Quiet>No runs in this period.</Quiet>
			) : (
				<Rows>
					{agents.map((agent) => (
						<Row
							key={agent.agentId}
							title={<AgentLink {...agent} />}
							detail={
								<>
									{plural(agent.tokens, 'token')} · <Ago at={agent.lastRunAt} />
								</>
							}
							value={plural(agent.runs, 'run')}
							note={<Failures failed={agent.failed} total={agent.runs} />}
						/>
					))}
				</Rows>
			)}
		</Section>
	)
}

export function ToolUse({ tools }: { tools: Activity['tools'] }) {
	return (
		<Section title="Tools and MCP" description="Most used, with failure rates">
			{tools.length === 0 ? (
				<Quiet>No tool calls in this period.</Quiet>
			) : (
				<Rows>
					{tools.map((tool) => (
						<Row
							key={`${tool.server ?? ''}/${tool.tool}`}
							title={toolTitle(tool.tool)}
							detail={tool.server ? `MCP · ${tool.server}` : 'Built in'}
							value={plural(tool.calls, 'call')}
							note={<Failures failed={tool.failures} total={tool.calls} />}
						/>
					))}
				</Rows>
			)}
		</Section>
	)
}

export function Triggers({ triggers }: { triggers: Activity['triggers'] }) {
	return (
		<Section title="Schedules and webhooks" description="Runs that started on their own">
			{triggers.length === 0 ? (
				<Quiet>No webhooks, and no schedule has run in this period.</Quiet>
			) : (
				<Rows>
					{triggers.map((trigger) => {
						const Icon = trigger.kind === 'schedule' ? CalendarClockIcon : WebhookIcon
						const detail = [
							TRIGGER_LABELS[trigger.kind],
							trigger.enabled === false && 'Off',
							trigger.lastDelivery && DELIVERY_LABELS[trigger.lastDelivery],
						]
						return (
							<Row
								key={`${trigger.agentId}/${trigger.kind}`}
								icon={<Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
								title={<AgentLink {...trigger} />}
								detail={detail.filter(Boolean).join(' · ')}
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
					})}
				</Rows>
			)}
		</Section>
	)
}

/** The org's agents, as a list that reads the same on a phone and a desktop. */
export function AgentList({
	agents,
}: {
	agents: Array<{ id: string; name: string; modelLabel: string; lastActivityMs: number | null }>
}) {
	return (
		<Section title="Agents" description="Open an agent to chat">
			<Rows>
				{agents.map((agent) => (
					<Row
						key={agent.id}
						title={<AgentLink agentId={agent.id} agentName={agent.name} />}
						detail={agent.modelLabel}
						note={agent.lastActivityMs === null ? null : <Ago at={agent.lastActivityMs} />}
					/>
				))}
			</Rows>
		</Section>
	)
}
