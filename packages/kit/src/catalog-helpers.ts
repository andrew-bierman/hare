import { type ModelPrice, REASONING_EFFORTS, type ReasoningEffort } from './catalog'

export type RawProperty = { property_id?: unknown; value?: unknown }

function firstNonWhitespaceCode(value: string): number {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i)
		if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return code
	}
	return -1
}

/**
 * The binding types every property value as a string, but structured ones
 * (price, reasoning_effort) arrive as JSON values; accept both spellings.
 */
export function structured(value: unknown): unknown {
	if (typeof value !== 'string' || value.length === 0) return value
	const c = firstNonWhitespaceCode(value)
	// Skip JSON.parse exception path for plain text strings that cannot start a JSON value.
	if (
		c !== 0x7b && // {
		c !== 0x5b && // [
		c !== 0x22 && // "
		c !== 0x74 && // t
		c !== 0x66 && // f
		c !== 0x6e && // n
		c !== 0x2d && // -
		(c < 0x30 || c > 0x39) // 0-9
	) {
		return value
	}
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
	let input: number | undefined
	let output: number | undefined
	let cachedInput: number | undefined
	let cacheWriteSpaced: number | undefined
	let cacheWriteDashed: number | undefined
	let seenInput = false
	let seenOutput = false
	let seenCachedInput = false
	let seenCacheWriteSpaced = false
	let seenCacheWriteDashed = false
	for (const e of entries as Array<{ unit?: unknown; price?: unknown; currency?: unknown }>) {
		if (!e || (e.currency !== undefined && e.currency !== 'USD')) continue
		switch (e.unit) {
			case 'per M input tokens':
				if (!seenInput) {
					seenInput = true
					input = amount(e.price)
				}
				break
			case 'per M output tokens':
				if (!seenOutput) {
					seenOutput = true
					output = amount(e.price)
				}
				break
			case 'per M cached input tokens':
				if (!seenCachedInput) {
					seenCachedInput = true
					cachedInput = amount(e.price)
				}
				break
			case 'per M cache write tokens':
				if (!seenCacheWriteSpaced) {
					seenCacheWriteSpaced = true
					cacheWriteSpaced = amount(e.price)
				}
				break
			case 'per M cache-write tokens':
				if (!seenCacheWriteDashed) {
					seenCacheWriteDashed = true
					cacheWriteDashed = amount(e.price)
				}
				break
		}
	}
	if (input === undefined || output === undefined) return null
	return {
		input,
		cachedInput: cachedInput ?? input,
		output,
		cacheWrite: cacheWriteSpaced ?? cacheWriteDashed ?? null,
	}
}

export function effortsOf(value: unknown): { efforts: ReasoningEffort[]; mandatory: boolean } {
	const given = structured(value) as { supported_efforts?: unknown; mandatory?: unknown } | null
	const mandatory = flag(given?.mandatory)
	const listed = Array.isArray(given?.supported_efforts) ? given.supported_efforts : null
	if (!listed || listed.length === 0) return { efforts: [], mandatory }
	const listedSet = new Set<unknown>(listed)
	const efforts: ReasoningEffort[] = []
	for (const effort of REASONING_EFFORTS) {
		if (listedSet.has(effort) && !(mandatory && effort === 'none')) efforts.push(effort)
	}
	return { efforts, mandatory }
}
