import { lazy, Suspense } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const DailyBarChartCanvas = lazy(() => import('./daily-bar-chart-canvas'))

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

/** One bar per day. The plot is hidden from assistive tech, which reads the same days as a table. */
export function DailyBarChart({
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
	return (
		<Card>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				<CardDescription>{description}</CardDescription>
			</CardHeader>
			<CardContent>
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
}
