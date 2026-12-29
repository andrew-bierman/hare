import { type ModelPrice, REASONING_EFFORTS } from './catalog'

export type RawProperty = { property_id?: unknown; value?: unknown }

/**
 * The binding types every property value as a string, but structured ones
 * (price, reasoning_effort) arrive as JSON values; accept both spellings.
 */
export function structured(value: unknown): unknown {
	if (typeof value !== 'string') return value
	try {
		return JSON.parse(value)
	} catch {
		return value
	}
}

export function flag(value: unknown) {
	return value === true || value === 'true'
}

/**
 * Custom provider list responses do not require `enable`; an absent flag means
 * enabled, while an explicit false (boolean or string) disables the entry.
 */
export function enabledUnlessDisabled(value: unknown) {
	return value === undefined || flag(value)
}

export function amount(value: unknown) {
	// `Number('')` is 0, which would list a model with a blank price as free.
	if (typeof value === 'string' && !value.trim()) return undefined
	const n = typeof value === 'string' ? Number(value) : value
	return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
}

export function priceOf(value: unknown): ModelPrice | null {
	const entries = structured(value)
	if (!Array.isArray(entries)) return null
	const per = (unit: string) =>
		amount(
			(entries as Array<{ unit?: unknown; price?: unknown; currency?: unknown }>).find(
				(e) => e?.unit === unit && (e.currency === undefined || e.currency === 'USD'),
			)?.price,
		)
	const input = per('per M input tokens')
	const output = per('per M output tokens')
	if (input === undefined || output === undefined) return null
	return {
		input,
		cachedInput: per('per M cached input tokens') ?? input,
		output,
		cacheWrite: per('per M cache write tokens') ?? per('per M cache-write tokens') ?? null,
	}
}

export function effortsOf(value: unknown) {
	const given = structured(value) as { supported_efforts?: unknown; mandatory?: unknown } | null
	const mandatory = flag(given?.mandatory)
	const listed = Array.isArray(given?.supported_efforts) ? given.supported_efforts : []
	const efforts = REASONING_EFFORTS.filter(
		(effort) => listed.includes(effort) && !(mandatory && effort === 'none'),
	)
	return { efforts, mandatory }
}
