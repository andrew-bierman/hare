// Pure analytics, CSV export, daily-cap budget progress, and agent spend ranking helpers.

export interface DailySeriesPoint {
	readonly date: string
	readonly value: number
	readonly label: string
	readonly note?: string
}

export interface DailySeriesSummary {
	readonly total: number
	readonly average: number
	readonly activeDays: number
	readonly peak: DailySeriesPoint | null
}

/** Single-pass summary of a daily bar-chart series (total, active days, average, and peak day). */
export function summarizeDailySeries(data: readonly DailySeriesPoint[]): DailySeriesSummary {
	if (data.length === 0) {
		return { total: 0, average: 0, activeDays: 0, peak: null }
	}
	let total = 0
	let activeDays = 0
	let peak: DailySeriesPoint | null = null
	for (const point of data) {
		total += point.value
		if (point.value > 0) activeDays += 1
		if (peak === null || point.value > peak.value) {
			peak = point
		}
	}
	return {
		total,
		average: total / data.length,
		activeDays,
		peak,
	}
}

function escapeCsvCell(value: string): string {
	if (/[",\r\n]/.test(value)) {
		return `"${value.replaceAll('"', '""')}"`
	}
	return value
}

/** Serializes a daily chart series to RFC-4180 CSV for one-click clipboard export. */
export function dailySeriesToCsv(data: readonly DailySeriesPoint[], valueName: string): string {
	const header = ['date', escapeCsvCell(valueName.toLowerCase()), 'label', 'note'].join(',')
	const rows = data.map((point) =>
		[
			escapeCsvCell(point.date),
			String(point.value),
			escapeCsvCell(point.label),
			escapeCsvCell(point.note ?? ''),
		].join(','),
	)
	return [header, ...rows].join('\n')
}

export type CapProgressTone = 'normal' | 'warning' | 'critical'

export interface DailyCapProgress {
	readonly percent: number
	readonly clampedPercent: number
	readonly remainingMicroUsd: number
	readonly tone: CapProgressTone
}

/** Computes percentage utilization, remaining headroom, and warning tone against a daily cap. */
export function computeDailyCapProgress(
	todaySpendMicroUsd: number,
	dailyCapMicroUsd: number | null,
): DailyCapProgress | null {
	if (dailyCapMicroUsd === null || dailyCapMicroUsd <= 0) return null
	const rawPercent = (Math.max(0, todaySpendMicroUsd) / dailyCapMicroUsd) * 100
	const percent = Math.round(rawPercent)
	const clampedPercent = Math.min(100, Math.max(0, Math.round(rawPercent)))
	const remainingMicroUsd = Math.max(0, dailyCapMicroUsd - Math.max(0, todaySpendMicroUsd))
	const tone: CapProgressTone =
		rawPercent >= 95 ? 'critical' : rawPercent >= 75 ? 'warning' : 'normal'
	return { percent, clampedPercent, remainingMicroUsd, tone }
}

const compactUsd = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
	notation: 'compact',
	maximumFractionDigits: 2,
})

/** Short USD axis tick from micro-USD: `$0`, `$0.05`, `$12.34`, `$1.2K`. */
export function formatCompactUsdTick(microUsd: number): string {
	const usd = microUsd / 1_000_000
	if (usd === 0) return '$0'
	const abs = Math.abs(usd)
	if (abs >= 1_000) return compactUsd.format(usd)
	if (abs >= 0.01) return `$${usd.toFixed(2).replace(/\.00$/, '')}`
	if (abs >= 0.0001) return `$${usd.toFixed(4).replace(/0+$/, '')}`
	return usd > 0 ? '<$0.0001' : '>-$0.0001'
}

export interface AgentSpendRow {
	readonly agentId: string
	readonly agentName: string
	readonly spendMicroUsd: number
}

export interface RankedAgentSpendRow extends AgentSpendRow {
	readonly sharePercent: number
}

/** Sorts today's per-agent spend descending and computes each agent's percentage share. */
export function rankAgentSpendToday(
	rows: readonly AgentSpendRow[],
	totalOrgSpendMicroUsd: number,
): RankedAgentSpendRow[] {
	const sumFromRows = rows.reduce((acc, row) => acc + Math.max(0, row.spendMicroUsd), 0)
	const denominator = Math.max(totalOrgSpendMicroUsd, sumFromRows)
	return [...rows]
		.sort((a, b) => {
			if (b.spendMicroUsd !== a.spendMicroUsd) return b.spendMicroUsd - a.spendMicroUsd
			return a.agentName.localeCompare(b.agentName, undefined, { sensitivity: 'base' })
		})
		.map((row) => ({
			...row,
			sharePercent:
				denominator > 0
					? Math.min(100, Math.round((Math.max(0, row.spendMicroUsd) / denominator) * 100))
					: 0,
		}))
}
