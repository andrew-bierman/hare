import { formatMicroUsd } from '@hare/kit/browser'
import type { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo } from 'react'
import { DailyBarChart } from '@/components/daily-bar-chart'
import { Money } from '@/components/ledger-list'
import { LoadError } from '@/components/load-error'
import { CapReset, LocalDateTime } from '@/components/local-time'
import { TimeZoneCombobox } from '@/components/timezone-combobox'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import type { dailySpendQuery, usageSummaryQuery } from '@/lib/usage'
import {
	computeDailyCapProgress,
	formatCompactUsdTick,
	rankAgentSpendToday,
} from '@/lib/usage-insights'

export type UsageSummaryData = Awaited<
	ReturnType<NonNullable<ReturnType<typeof usageSummaryQuery>['queryFn']>>
>
export type DailySpendData = Awaited<
	ReturnType<NonNullable<ReturnType<typeof dailySpendQuery>['queryFn']>>
>

function UsageSummaryCards({
	summary,
	updatingTimezone,
	onChangeTimezone,
}: {
	summary: UsageSummaryData
	updatingTimezone: boolean
	onChangeTimezone: (tz: string) => void
}) {
	const capProgress = useMemo(
		() => computeDailyCapProgress(summary.todayOrgSpendMicroUsd, summary.dailyCapMicroUsd),
		[summary.todayOrgSpendMicroUsd, summary.dailyCapMicroUsd],
	)

	return (
		<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
			<Card>
				<CardHeader>
					<CardDescription>
						{summary.mode === 'self' ? 'Billing mode' : 'Balance (USD)'}
					</CardDescription>
					<CardTitle className="text-2xl tabular-nums">
						{summary.mode === 'self' ? 'Self-hosted' : <Money microUsd={summary.balanceMicroUsd} />}
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-2">
					{summary.mode === 'self' ? (
						<p className="text-muted-foreground text-xs">
							Self-hosted: no credit balance required. Usage is still recorded below.
						</p>
					) : null}
					<div className="flex flex-wrap gap-2">
						<Badge variant={summary.status === 'active' ? 'secondary' : 'destructive'}>
							{summary.status === 'active' ? 'Active' : 'Suspended'}
						</Badge>
						{summary.voiceEnabled ? (
							<Badge variant="outline">Voice enabled</Badge>
						) : (
							<Badge variant="secondary">Voice disabled by admin</Badge>
						)}
					</div>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardDescription>Today&apos;s org spend ({summary.timezone}, USD)</CardDescription>
					<CardTitle className="text-2xl tabular-nums">
						<Money microUsd={summary.todayOrgSpendMicroUsd} />
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-1.5 text-muted-foreground text-xs">
					{summary.dailyCapMicroUsd !== null ? (
						<>
							<div className="flex items-center justify-between gap-2 tabular-nums">
								<span>
									Daily cap: <Money microUsd={summary.dailyCapMicroUsd} />
								</span>
								{capProgress ? (
									<span
										className={
											capProgress.tone === 'critical'
												? 'font-medium text-destructive'
												: capProgress.tone === 'warning'
													? 'font-medium text-amber-700 dark:text-amber-400'
													: undefined
										}
									>
										{capProgress.percent}% used
									</span>
								) : null}
							</div>
							{capProgress ? (
								<div
									role="progressbar"
									aria-label="Daily spend cap usage"
									aria-valuemin={0}
									aria-valuemax={100}
									aria-valuenow={capProgress.clampedPercent}
									className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
								>
									<div
										className={
											capProgress.tone === 'critical'
												? 'h-full rounded-full bg-destructive transition-all'
												: capProgress.tone === 'warning'
													? 'h-full rounded-full bg-amber-500 transition-all'
													: 'h-full rounded-full bg-primary transition-all'
										}
										style={{ width: `${capProgress.clampedPercent}%` }}
									/>
								</div>
							) : null}
						</>
					) : (
						<span>No org daily cap</span>
					)}
					<span>
						<CapReset timeZone={summary.timezone} />
					</span>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardDescription>Agents active today ({summary.timezone})</CardDescription>
					<CardTitle className="text-2xl tabular-nums">{summary.todayByAgent.length}</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-2 text-muted-foreground text-xs">
					<span>
						Since{' '}
						<LocalDateTime
							value={summary.todayStartMs}
							options={{
								timeZone: summary.timezone,
								dateStyle: 'short',
								timeStyle: 'short',
							}}
						/>{' '}
						({summary.timezone})
					</span>
					<div className="flex flex-col gap-1 pt-1">
						<Label htmlFor="org-timezone" className="text-xs text-foreground">
							Spend-day timezone
						</Label>
						{summary.canManageTimezone ? (
							<TimeZoneCombobox
								id="org-timezone"
								value={summary.timezone}
								disabled={updatingTimezone}
								onChange={onChangeTimezone}
							/>
						) : (
							<span className="text-foreground">{summary.timezone}</span>
						)}
					</div>
				</CardContent>
			</Card>
		</div>
	)
}

export function UsageSummarySection({
	summary,
	daily,
	updatingTimezone,
	onChangeTimezone,
}: {
	summary: ReturnType<typeof useQuery<UsageSummaryData>>
	daily: DailySpendData | undefined
	updatingTimezone: boolean
	onChangeTimezone: (tz: string) => void
}) {
	const chartData = useMemo(
		() =>
			daily?.days.some((day) => day.spendMicroUsd > 0)
				? daily.days.map((day) => ({
						date: day.date,
						value: day.spendMicroUsd,
						label: formatMicroUsd(day.spendMicroUsd),
					}))
				: null,
		[daily],
	)

	const rankedAgents = useMemo(
		() =>
			summary.data
				? rankAgentSpendToday(summary.data.todayByAgent, summary.data.todayOrgSpendMicroUsd)
				: [],
		[summary.data],
	)

	if (summary.isPending) {
		return (
			<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
				<Skeleton className="h-28 w-full" />
				<Skeleton className="h-28 w-full" />
				<Skeleton className="h-28 w-full" />
			</div>
		)
	}
	if (summary.isError) {
		return <LoadError title="Could not load usage summary" query={summary} />
	}
	return (
		<>
			<UsageSummaryCards
				summary={summary.data}
				updatingTimezone={updatingTimezone}
				onChangeTimezone={onChangeTimezone}
			/>
			{chartData && daily ? (
				<DailyBarChart
					title="Daily spend"
					description={`Last ${daily.days.length} days (${daily.timeZone}, USD)`}
					valueName="Spend"
					data={chartData}
					formatTick={formatCompactUsdTick}
				/>
			) : null}
			<Card>
				<CardHeader>
					<CardTitle>Today&apos;s spend by agent</CardTitle>
					<CardDescription>
						Charges recorded since midnight in {summary.data.timezone} (USD).
					</CardDescription>
				</CardHeader>
				<CardContent>
					{rankedAgents.length === 0 ? (
						<p className="text-sm text-muted-foreground">No spend recorded today.</p>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Agent</TableHead>
									<TableHead className="hidden w-36 sm:table-cell">Share</TableHead>
									<TableHead className="text-right">Spend (USD)</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rankedAgents.map((row) => (
									<TableRow key={row.agentId}>
										{/* Wraps, so a long name never pushes the spend column out of view. */}
										<TableCell className="whitespace-normal break-words">
											<Link
												to="/chat/$agentId"
												params={{ agentId: row.agentId }}
												search={{ setup: undefined }}
												className="font-medium hover:underline"
											>
												{row.agentName}
											</Link>
										</TableCell>
										<TableCell className="hidden sm:table-cell">
											<div className="flex items-center gap-2 text-muted-foreground text-xs tabular-nums">
												<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
													<div
														className="h-full rounded-full bg-primary/80"
														style={{ width: `${row.sharePercent}%` }}
													/>
												</div>
												<span className="w-8 text-right">{row.sharePercent}%</span>
											</div>
										</TableCell>
										<TableCell className="text-right tabular-nums">
											<Money microUsd={row.spendMicroUsd} />
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>
		</>
	)
}
