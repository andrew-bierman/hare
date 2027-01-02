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

function positiveCount(n: unknown): number {
	return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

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
	const input = positiveCount(given.inputTokens)
	const cachedInput = Math.min(
		input,
		positiveCount(given.inputTokenDetails?.cacheReadTokens ?? given.cachedInputTokens),
	)
	const cacheWrite = Math.min(
		Math.max(0, input - cachedInput),
		positiveCount(given.inputTokenDetails?.cacheWriteTokens ?? given.cacheWriteTokens),
	)
	return { input, cachedInput, output: positiveCount(given.outputTokens), cacheWrite }
}

/** A step's token counts as the ledger records them (`qty`), whoever bills the call. */
export function tokenQty(usage: StepUsage): Record<string, number> {
	return {
		inputTokens: usage.input,
		cachedInputTokens: usage.cachedInput,
		cacheWriteTokens: usage.cacheWrite,
		outputTokens: usage.output,
	}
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

const MAX_TZ_CACHE = 128
const DAY_MS = 86_400_000

const validTimeZones = new Map<string, boolean>()
const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>()
const offsetFormatters = new Map<string, Intl.DateTimeFormat>()

function isUtcZone(timeZone: string): boolean {
	return timeZone === 'UTC' || timeZone === 'Etc/UTC'
}

function setBounded<V>(cache: Map<string, V>, key: string, value: V): V {
	if (cache.size >= MAX_TZ_CACHE) {
		const oldest = cache.keys().next().value
		if (oldest !== undefined) cache.delete(oldest)
	}
	cache.set(key, value)
	return value
}

function getDayKeyFormatter(timeZone: string): Intl.DateTimeFormat {
	const cached = dayKeyFormatters.get(timeZone)
	if (cached) return cached
	return setBounded(
		dayKeyFormatters,
		timeZone,
		new Intl.DateTimeFormat('en-US', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
		}),
	)
}

function getOffsetFormatter(timeZone: string): Intl.DateTimeFormat {
	const cached = offsetFormatters.get(timeZone)
	if (cached) return cached
	return setBounded(
		offsetFormatters,
		timeZone,
		new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		}),
	)
}

/** Whether `timeZone` is an IANA timezone this runtime knows. */
export function isTimeZone(timeZone: string) {
	if (isUtcZone(timeZone)) return true
	const cached = validTimeZones.get(timeZone)
	if (cached !== undefined) return cached
	try {
		getDayKeyFormatter(timeZone)
		return setBounded(validTimeZones, timeZone, true)
	} catch {
		return setBounded(validTimeZones, timeZone, false)
	}
}

/** The calendar day (`YYYY-MM-DD`) that `at` falls on in `timeZone`. */
export function dayKey(at: number, timeZone: string) {
	if (isUtcZone(timeZone)) {
		const d = new Date(at)
		const y = String(d.getUTCFullYear()).padStart(4, '0')
		const m = String(d.getUTCMonth() + 1).padStart(2, '0')
		const day = String(d.getUTCDate()).padStart(2, '0')
		return `${y}-${m}-${day}`
	}
	const parts = getDayKeyFormatter(timeZone).formatToParts(at)
	let year = ''
	let month = ''
	let day = ''
	for (const p of parts) {
		if (p.type === 'year') year = p.value
		else if (p.type === 'month') month = p.value
		else if (p.type === 'day') day = p.value
	}
	return `${year}-${month}-${day}`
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
	if (isUtcZone(timeZone)) return 0
	const parts = getOffsetFormatter(timeZone).formatToParts(at)
	let year = 0
	let month = 0
	let day = 0
	let hour = 0
	let minute = 0
	let second = 0
	for (const p of parts) {
		switch (p.type) {
			case 'year':
				year = Number(p.value)
				break
			case 'month':
				month = Number(p.value)
				break
			case 'day':
				day = Number(p.value)
				break
			case 'hour':
				hour = Number(p.value)
				break
			case 'minute':
				minute = Number(p.value)
				break
			case 'second':
				second = Number(p.value)
				break
		}
	}
	const local = Date.UTC(year, month - 1, day, hour, minute, second)
	return local - (at - (at % 1000))
}

/**
 * The instant (epoch ms) the calendar day containing `at` began in `timeZone`. On a DST change day the day is
 * 23 or 25 hours long, so the start is found from the zone's offset at midnight, not at `at`.
 */
export function dayStart(at: number, timeZone: string) {
	if (isUtcZone(timeZone)) {
		return Math.floor(at / DAY_MS) * DAY_MS
	}
	const targetDay = dayKey(at, timeZone)
	const y = Number(targetDay.slice(0, 4))
	const m = Number(targetDay.slice(5, 7))
	const d = Number(targetDay.slice(8, 10))
	const midnightUtc = Date.UTC(y, m - 1, d)
	const guess = midnightUtc - zoneOffsetMs(midnightUtc, timeZone)
	// The offset at the first guess can differ from the one at local midnight; one correction settles it.
	const start = midnightUtc - zoneOffsetMs(guess, timeZone)
	// Where DST skips midnight, no instant reads 00:00 and the correction lands in the day before; the first
	// guess is then the moment the clocks change, which is when the day begins.
	return dayKey(start, timeZone) === targetDay ? start : guess
}

/** The instant (epoch ms) the next calendar day begins in `timeZone` after `at`. */
export function nextDayStart(at: number, timeZone: string) {
	if (isUtcZone(timeZone)) {
		return dayStart(at, timeZone) + DAY_MS
	}
	// Jump 26 hours past today's start so a 25-hour fall-back DST day still lands on tomorrow.
	return dayStart(dayStart(at, timeZone) + 26 * 60 * 60 * 1000, timeZone)
}

/** The last `count` calendar days in `timeZone`, oldest first and ending today, and when the first began. */
export function recentDays(options: { now: number; timeZone: string; count: number }) {
	const { now, timeZone, count } = options
	let start = dayStart(now, timeZone)
	const reversed = [dayKey(start, timeZone)]
	while (reversed.length < count) {
		// Step back safely inside the previous local calendar day (handles 23h/25h DST days).
		start = dayStart(start - 12 * 3_600_000, timeZone)
		reversed.push(dayKey(start, timeZone))
	}
	reversed.reverse()
	return { days: reversed, start }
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

/** What someone whose account deletion is recorded is told, everywhere they are refused. */
export const ACCOUNT_CLOSING_MESSAGE =
	"This account is being deleted. This can take a few days. You can sign up again once it's done."
