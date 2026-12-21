/** Integer micro-USD (1 USD = 1 000 000) as dollars, e.g. 270000 → "$0.27". */
export function formatMicroUsd(microUsd: number): string {
	const usd = microUsd / 1_000_000
	return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: usd < 0.01 ? 4 : 2 })}`
}

/** A chat model's per-million-token price, input then output. */
export function formatTokenPrice(price: { input: number; output: number }): string {
	return `${formatMicroUsd(price.input)} in · ${formatMicroUsd(price.output)} out / 1M tokens`
}
