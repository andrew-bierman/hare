import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import type { DailyPoint } from './daily-bar-chart'

/** `2026-07-15` as `Jul 15`; parsed in UTC so the day never shifts with the viewer's timezone. */
const formatDay = (date: string) =>
	new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	})

export default function DailyBarChartCanvas({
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
					width={52}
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
