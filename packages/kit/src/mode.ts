// Browser-safe deployment mode and default-value parsers shared by hare-web, hare-agents, and @hare/data.

/** Deployment mode from `HARE_MODE`: `"hosted"` enforces billing & allowlist; `"self"` relaxes them. */
export type HareMode = 'hosted' | 'self'

/** Hosted default price of one `web_search` tool call in integer micro-USD ($0.25 / 1,000 requests). */
export const DEFAULT_WEB_SEARCH_MICRO_USD = 250

/** Parses `HARE_MODE`. Fails closed: only an explicit `"self"` (case-insensitive, trimmed) relaxes the hosted gates; unset or anything else is `"hosted"`. */
export function parseHareMode(value: string | undefined | null): HareMode {
	return value?.trim().toLowerCase() === 'self' ? 'self' : 'hosted'
}

/** True when `HARE_MODE` resolves to `"self"`. */
export function isSelfHosted(value: string | undefined | null): boolean {
	return parseHareMode(value) === 'self'
}

/** Parses `HARE_WEB_SEARCH_MICRO_USD`, defaulting to `DEFAULT_WEB_SEARCH_MICRO_USD` when unset or invalid. */
export function parseWebSearchMicroUsd(value: string | undefined | null): number {
	const trimmed = value?.trim()
	if (!trimmed) return DEFAULT_WEB_SEARCH_MICRO_USD
	const parsed = Number(trimmed)
	if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_WEB_SEARCH_MICRO_USD
	return Math.trunc(parsed)
}
