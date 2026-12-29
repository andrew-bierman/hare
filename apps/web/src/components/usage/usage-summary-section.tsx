import { formatMicroUsd } from '@hare/kit/browser'
import type { useQuery } from '@tanstack/react-query'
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
				<CardContent className="flex flex-col gap-1 text-muted-foreground text-xs">
					{summary.dailyCapMicroUsd !== null ? (
						<span>
							Daily cap: <Money microUsd={summary.dailyCapMicroUsd} />
						</span>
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
					formatTick={formatMicroUsd}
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
					{summary.data.todayByAgent.length === 0 ? (
						<p className="text-sm text-muted-foreground">No spend recorded today.</p>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Agent</TableHead>
									<TableHead className="text-right">Spend (USD)</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{summary.data.todayByAgent.map((row) => (
									<TableRow key={row.agentId}>
										<TableCell>{row.agentName}</TableCell>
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
