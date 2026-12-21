'use client'

import { formatMicroUsd } from '@hare/kit/browser'
import * as React from 'react'
import { Area, AreaChart, CartesianGrid, XAxis } from 'recharts'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from '@/components/ui/chart'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/hooks/use-mobile'

export const description = 'Daily spend area chart'

export interface DailySpendPoint {
	date: string
	spendMicroUsd: number
}

const chartConfig = {
	spendUsd: {
		label: 'Spend (USD)',
		color: 'var(--primary)',
	},
} satisfies ChartConfig

function formatDayLabel(value: string) {
	// Parse YYYY-MM-DD in UTC so the label never shifts by a day in negative browser offsets.
	const [y, m, d] = value.split('-').map(Number)
	const date = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1))
	return date.toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	})
}

export function ChartAreaInteractive({
	data,
	timeZone,
}: {
	data: DailySpendPoint[]
	timeZone: string
}) {
	const isMobile = useIsMobile()
	const [timeRange, setTimeRange] = React.useState('30d')

	React.useEffect(() => {
		if (isMobile) {
			setTimeRange('7d')
		}
	}, [isMobile])

	const filteredData = React.useMemo(() => {
		const slice = timeRange === '7d' ? data.slice(-7) : data
		return slice.map((point) => ({
			date: point.date,
			spendMicroUsd: point.spendMicroUsd,
			spendUsd: point.spendMicroUsd / 1_000_000,
		}))
	}, [data, timeRange])

	const totalMicroUsd = React.useMemo(
		() => filteredData.reduce((acc, point) => acc + point.spendMicroUsd, 0),
		[filteredData],
	)

	return (
		<Card className="@container/card">
			<CardHeader>
				<CardTitle>Daily spend</CardTitle>
				<CardDescription>
					<span className="hidden @[540px]/card:block">
						{formatMicroUsd(totalMicroUsd)} over the last{' '}
						{timeRange === '7d' ? '7 days' : '30 days'} ({timeZone})
					</span>
					<span className="@[540px]/card:hidden">
						{formatMicroUsd(totalMicroUsd)} ({timeRange === '7d' ? '7d' : '30d'})
					</span>
				</CardDescription>
				<CardAction>
					<ToggleGroup
						type="single"
						value={timeRange}
						onValueChange={(value) => {
							if (value) setTimeRange(value)
						}}
						variant="outline"
						className="hidden *:data-[slot=toggle-group-item]:px-4! @[767px]/card:flex"
					>
						<ToggleGroupItem value="30d">Last 30 days</ToggleGroupItem>
						<ToggleGroupItem value="7d">Last 7 days</ToggleGroupItem>
					</ToggleGroup>
					<Select value={timeRange} onValueChange={setTimeRange}>
						<SelectTrigger
							className="flex w-40 **:data-[slot=select-value]:block **:data-[slot=select-value]:truncate @[767px]/card:hidden"
							size="sm"
							aria-label="Select a time range"
						>
							<SelectValue placeholder="Last 30 days" />
						</SelectTrigger>
						<SelectContent className="rounded-xl">
							<SelectItem value="30d" className="rounded-lg">
								Last 30 days
							</SelectItem>
							<SelectItem value="7d" className="rounded-lg">
								Last 7 days
							</SelectItem>
						</SelectContent>
					</Select>
				</CardAction>
			</CardHeader>
			<CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
				<ChartContainer config={chartConfig} className="aspect-auto h-[250px] w-full">
					<AreaChart data={filteredData}>
						<defs>
							<linearGradient id="fillSpend" x1="0" y1="0" x2="0" y2="1">
								<stop offset="5%" stopColor="var(--color-spendUsd)" stopOpacity={0.8} />
								<stop offset="95%" stopColor="var(--color-spendUsd)" stopOpacity={0.1} />
							</linearGradient>
						</defs>
						<CartesianGrid vertical={false} />
						<XAxis
							dataKey="date"
							tickLine={false}
							axisLine={false}
							tickMargin={8}
							minTickGap={32}
							tickFormatter={formatDayLabel}
						/>
						<ChartTooltip
							cursor={false}
							content={
								<ChartTooltipContent
									labelFormatter={(value) => formatDayLabel(String(value))}
									formatter={(_value, _name, item) => (
										<div className="flex w-full items-center justify-between gap-4">
											<span className="text-muted-foreground">Spend</span>
											<span className="font-mono font-medium tabular-nums">
												{formatMicroUsd(Number(item.payload?.spendMicroUsd ?? 0))}
											</span>
										</div>
									)}
									indicator="dot"
								/>
							}
						/>
						<Area
							dataKey="spendUsd"
							type="natural"
							fill="url(#fillSpend)"
							stroke="var(--color-spendUsd)"
						/>
					</AreaChart>
				</ChartContainer>
			</CardContent>
		</Card>
	)
}
