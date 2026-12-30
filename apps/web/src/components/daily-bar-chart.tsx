import { CheckIcon, CopyIcon } from 'lucide-react'
import { lazy, memo, Suspense, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { dailySeriesToCsv, summarizeDailySeries } from '@/lib/usage-insights'

export interface DailyPoint {
	/** `YYYY-MM-DD` in the org's timezone. */
	date: string
	value: number
	/** The value in words, for the tooltip and the table. */
	label: string
	note?: string
}

/** `2026-07-15` as `Jul 15`; parsed in UTC so the day never shifts with the viewer's timezone. */
const formatDay = (date: string) =>
	new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	})

const DailyBarChartCanvas = lazy(async () => {
	const [
		{ Bar, BarChart, CartesianGrid, XAxis, YAxis },
		{ ChartContainer, ChartTooltip, ChartTooltipContent },
	] = await Promise.all([import('recharts'), import('@/components/ui/chart')])
	function LazyDailyBarChartCanvas({
		valueName,
		data,
		formatTick,
	}: {
		valueName: string
		data: DailyPoint[]
		formatTick: (value: number) => string
	}) {
		return (
			<ChartContainer
				config={{ value: { label: valueName, color: 'var(--primary)' } }}
				className="aspect-auto h-44 w-full"
			>
				<BarChart data={data} accessibilityLayer={false} margin={{ left: 0, right: 0 }}>
					<CartesianGrid vertical={false} />
					<XAxis
						dataKey="date"
						tickLine={false}
						axisLine={false}
						tickMargin={8}
						minTickGap={24}
						tickFormatter={formatDay}
					/>
					<YAxis
						// Sized to the labels: a fixed width clipped the "$" off small amounts.
						width="auto"
						tickLine={false}
						axisLine={false}
						tickCount={4}
						tickFormatter={formatTick}
					/>
					<ChartTooltip
						content={
							<ChartTooltipContent
								labelFormatter={(date) => formatDay(String(date))}
								formatter={(_value, _name, item) => {
									const point = item.payload as DailyPoint
									return (
										<div className="grid gap-0.5 tabular-nums">
											<span>{point.label}</span>
											{point.note ? (
												<span className="text-muted-foreground">{point.note}</span>
											) : null}
										</div>
									)
								}}
							/>
						}
					/>
					<Bar dataKey="value" fill="var(--color-value)" radius={[4, 4, 0, 0]} maxBarSize={24} />
				</BarChart>
			</ChartContainer>
		)
	}
	return { default: LazyDailyBarChartCanvas }
})

/** One bar per day. The plot is hidden from assistive tech, which reads the same days as a table. */
export const DailyBarChart = memo(function DailyBarChart({
	title,
	description,
	valueName,
	data,
	formatTick,
}: {
	title: string
	description: string
	valueName: string
	data: DailyPoint[]
	formatTick: (value: number) => string
}) {
	const summary = useMemo(() => summarizeDailySeries(data), [data])
	const { copied, copy } = useCopyFeedback()

	return (
		<Card>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				<CardDescription>{description}</CardDescription>
				{data.length > 0 ? (
					<CardAction>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							aria-label={`Copy ${title} CSV`}
							onClick={() =>
								void copy(dailySeriesToCsv(data, valueName), {
									errorMessage: 'Could not copy chart data.',
								})
							}
						>
							{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
							{copied ? 'Copied' : 'CSV'}
						</Button>
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent className="space-y-3">
				{summary.peak && summary.peak.value > 0 ? (
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground text-xs tabular-nums">
						<span>
							Peak:{' '}
							<strong className="font-medium text-foreground">
								{formatDay(summary.peak.date)}
							</strong>{' '}
							({summary.peak.label})
						</span>
						<span>
							Avg/day:{' '}
							<strong className="font-medium text-foreground">
								{formatTick(Math.round(summary.average))}
							</strong>
						</span>
						<span>
							Active: {summary.activeDays}/{data.length}d
						</span>
					</div>
				) : null}
				<div aria-hidden="true">
					<Suspense fallback={<div className="h-44 w-full" />}>
						<DailyBarChartCanvas valueName={valueName} data={data} formatTick={formatTick} />
					</Suspense>
				</div>
				<table className="sr-only">
					<caption>{title} by day</caption>
					<thead>
						<tr>
							<th scope="col">Day</th>
							<th scope="col">{valueName}</th>
						</tr>
					</thead>
					<tbody>
						{data.map((point) => (
							<tr key={point.date}>
								<th scope="row">{formatDay(point.date)}</th>
								<td>{[point.label, point.note].filter(Boolean).join(', ')}</td>
							</tr>
						))}
					</tbody>
				</table>
			</CardContent>
		</Card>
	)
})
