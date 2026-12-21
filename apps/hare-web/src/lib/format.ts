import { dayStart } from '@hare/kit/browser'

/** Integer micro-USD (1 USD = 1 000 000) as dollars, e.g. 270000 → "$0.27". */
export function formatMicroUsd(microUsd: number): string {
	const usd = microUsd / 1_000_000
	return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: usd < 0.01 ? 4 : 2 })}`
}

/** A chat model's per-million-token price, input then output. */
export function formatTokenPrice(price: { input: number; output: number }): string {
	return `${formatMicroUsd(price.input)} in · ${formatMicroUsd(price.output)} out / 1M tokens`
}

/** Human-readable cap reset string, e.g. "Resets at midnight UTC (in 5h 12m)". */
export function formatCapReset(options: { now?: number; timeZone: string }): string {
	const now = options.now ?? Date.now()
	const todayStart = dayStart(now, options.timeZone)
	// Step past even a 25-hour DST fall-back day to land on tomorrow's local midnight.
	const nextMidnight = dayStart(todayStart + 26 * 3_600_000, options.timeZone)
	const remainingMs = Math.max(0, nextMidnight - now)
	const totalMinutes = Math.ceil(remainingMs / 60_000)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	const wait = hours > 0 ? (minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`) : `${minutes}m`
	return `Resets at midnight ${options.timeZone} (in ${wait})`
}
