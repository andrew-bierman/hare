/**
 * Spend arithmetic for one model step: token counts from the AI SDK's usage
 * record, an estimated cost from a price table, the model AI Gateway says
 * answered, and the calendar day a turn belongs to. The ledger that stores
 * them lives in `@hare/data` (A5). Ported from Tern `src/agent/spend.ts`.
 */
import type { ModelPrice } from './catalog'

/** Who started a turn: a person typing/speaking (`user`), a non-interactive trigger (`event`), or an API/MCP run (`api`). */
export const TURN_ORIGINS = ['user', 'event', 'api'] as const
export type TurnOrigin = (typeof TURN_ORIGINS)[number]

/**
 * How an agent's daily spend cap is enforced:
 * - `hard` stops every turn once today's spend reaches `dailyCapUsd`.
 * - `soft_events` never blocks user turns at the daily cap; event/schedule turns downgrade to
 *   `model.fallbackId` after `dailyCapUsd` and stop only at `eventHardCeilingUsd`.
 */
export const CAP_MODES = ['hard', 'soft_events'] as const
export type CapMode = (typeof CAP_MODES)[number]

/** Effective daily hard ceiling (USD) for event turns in `soft_events` mode: explicit value, or 2× daily cap. */
export function effectiveEventCeilingUsd(limits: {
	dailyCapUsd: number
	eventHardCeilingUsd: number | null
}): number {
	return limits.eventHardCeilingUsd ?? limits.dailyCapUsd * 2
}

/** Tokens one model step used. Cached input is part of `input`. */
export interface StepUsage {
	input: number
	cachedInput: number
	output: number
	/** Tokens written to the prompt cache (AI SDK `cacheWriteTokens`); part of `input`. */
	cacheWrite: number
}

const TOKENS_PER_PRICE_UNIT = 1_000_000

/**
 * Token counts from the AI SDK's usage record. A provider that reports no
 * cache reads counts all input as uncached.
 */
export function usageOf(usage: unknown): StepUsage {
	const given = (usage ?? {}) as {
		inputTokens?: number
		outputTokens?: number
		cachedInputTokens?: number
		cacheWriteTokens?: number
		inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number }
	}
	const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)
	const input = count(given.inputTokens)
	const cachedInput = Math.min(
		input,
		count(given.inputTokenDetails?.cacheReadTokens ?? given.cachedInputTokens),
	)
	const cacheWrite = Math.min(
		Math.max(0, input - cachedInput),
		count(given.inputTokenDetails?.cacheWriteTokens ?? given.cacheWriteTokens),
	)
	return { input, cachedInput, output: count(given.outputTokens), cacheWrite }
}

/** Estimated US dollars for a step, or null without a price. Cache writes bill at the
 *  cache-write rate when known, else at the input rate — never the cached-input rate,
 *  which would undercharge by 10–50×. */
export function stepCost(usage: StepUsage, price: ModelPrice | undefined): number | null {
	if (!price) return null
	const written = Math.min(usage.cacheWrite ?? 0, Math.max(0, usage.input - usage.cachedInput))
	const uncached = usage.input - usage.cachedInput - written
	return (
		(uncached * price.input +
			usage.cachedInput * price.cachedInput +
			written * (price.cacheWrite ?? price.input) +
			usage.output * price.output) /
		TOKENS_PER_PRICE_UNIT
	)
}

/** Whether `timeZone` is an IANA timezone this runtime knows. */
export function isTimeZone(timeZone: string) {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone })
		return true
	} catch {
		return false
	}
}

/** The calendar day (`YYYY-MM-DD`) that `at` falls on in `timeZone`. */
export function dayKey(at: number, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(at)
	const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
	return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * The model that answered a step, as AI Gateway reports it in the step's
 * provider metadata; undefined when the step does not say.
 */
export function answeringModel(providerMetadata: unknown): string | undefined {
	const model = (providerMetadata as { cloudflare?: { model?: unknown } } | undefined)?.cloudflare
		?.model
	return typeof model === 'string' && model ? model : undefined
}

/**
 * The AI Gateway log ID (`cf-aig-log-id`) reported in the step's provider
 * metadata; undefined when absent.
 */
export function gatewayLogIdOf(providerMetadata: unknown): string | undefined {
	const logId = (providerMetadata as { cloudflare?: { logId?: unknown } } | undefined)?.cloudflare
		?.logId
	return typeof logId === 'string' && logId ? logId : undefined
}

/** Milliseconds `timeZone` is ahead of UTC at the instant `at`. */
function zoneOffsetMs(at: number, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
	}).formatToParts(at)
	const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
	const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'))
	return local - (at - (at % 1000))
}

/**
 * The instant (epoch ms) the calendar day containing `at` began in `timeZone`. On a DST change day the day is
 * 23 or 25 hours long, so the start is found from the zone's offset at midnight, not at `at`.
 */
export function dayStart(at: number, timeZone: string) {
	const [y, m, d] = dayKey(at, timeZone).split('-').map(Number) as [number, number, number]
	const midnightUtc = Date.UTC(y, m - 1, d)
	const guess = midnightUtc - zoneOffsetMs(midnightUtc, timeZone)
	// The offset at the first guess can differ from the one at local midnight; one correction settles it.
	const start = midnightUtc - zoneOffsetMs(guess, timeZone)
	// Where DST skips midnight, no instant reads 00:00 and the correction lands in the day before; the first
	// guess is then the moment the clocks change, which is when the day begins.
	return dayKey(start, timeZone) === dayKey(at, timeZone) ? start : guess
}

/** The instant (epoch ms) the next calendar day begins in `timeZone` after `at`. */
export function nextDayStart(at: number, timeZone: string) {
	// Jump 26 hours past today's start so a 25-hour fall-back DST day still lands on tomorrow.
	return dayStart(dayStart(at, timeZone) + 26 * 60 * 60 * 1000, timeZone)
}

/** The last `count` calendar days in `timeZone`, oldest first and ending today, and when the first began. */
export function recentDays(options: { now: number; timeZone: string; count: number }) {
	const { now, timeZone, count } = options
	let start = dayStart(now, timeZone)
	const days = [dayKey(start, timeZone)]
	while (days.length < count) {
		// Step back safely inside the previous local calendar day (handles 23h/25h DST days).
		start = dayStart(start - 12 * 3_600_000, timeZone)
		days.unshift(dayKey(start, timeZone))
	}
	return { days, start }
}

/** Human-readable reset countdown for a daily spend cap. */
export function formatCapReset(timeZone: string, now = Date.now()) {
	const safeTz = isTimeZone(timeZone) ? timeZone : 'UTC'
	const ms = Math.max(0, nextDayStart(now, safeTz) - now)
	const totalMinutes = Math.ceil(ms / 60_000)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return `Resets at midnight ${safeTz} (in ${hours}h ${minutes}m)`
}
