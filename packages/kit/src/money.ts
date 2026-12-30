/**
 * Money is an integer number of micro-USD (1 USD = 1 000 000) everywhere (plan §6). Prices are integers too:
 * micro-USD per million tokens, per call, or per the catalog's unit. Every charge is computed from the exact
 * rational cost and rounded up once, so hare never undercharges and never overcharges by 1 µ$ or more.
 * Floats appear only at boundaries, converted once by parsing their decimal string.
 */

export const MICRO_PER_USD = 1_000_000
/** Unified Billing reports amounts in cents (L9): 1 cent = 10 000 µ$. */
export const MICRO_PER_CENT = 10_000
const BPS = 10_000n
const PER_MILLION = 1_000_000n
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)
const DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/
const NONZERO_DIGIT_RE = /[1-9]/
const EXPONENT_RE = /e/i
const TRAILING_DECIMAL_ZEROS_RE = /\.?0+$/
const TRAILING_FRAC_ZEROS_RE = /0+$/
const FORMAT_DECIMAL_RE = /^(\d+)(?:\.(\d*))?$/

/** Throws unless `n` is a safe integer; every money value passes through here. */
export function assertMicro(n: number, what = 'amount'): number {
	if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a safe integer, got ${n}`)
	return n
}

function toSafe(n: bigint, what: string): number {
	if (n > MAX_SAFE_BIGINT || n < MIN_SAFE_BIGINT)
		throw new RangeError(`${what} is out of the safe integer range`)
	return Number(n)
}

/** ⌈a / b⌉ for b > 0. */
function ceilDiv(a: bigint, b: bigint) {
	const q = a / b
	return a % b > 0n ? q + 1n : q
}

/**
 * A cost as an exact rational: `numerator / denominator` micro-USD. `base` and `charge` round it up once.
 * Quantities are counts (tokens, seconds, characters, calls); prices are integer micro-USD per `per` units.
 */
export interface ExactCost {
	numerator: bigint
	denominator: bigint
}

/** Σ qty × price / per, kept exact. Every qty and price must be a non-negative safe integer. */
export function exactCost(
	lines: ReadonlyArray<{ qty: number; price: number; per: number }>,
): ExactCost {
	let denominator = 1n
	let uniformPer: number | null = null
	for (const { per } of lines) {
		assertMicro(per, 'per')
		if (per <= 0) throw new RangeError('per must be positive')
		if (uniformPer === null) {
			uniformPer = per
			denominator = BigInt(per)
			continue
		}
		if (per === uniformPer) continue
		uniformPer = -1
		// Least common multiple keeps the sum exact.
		const p = BigInt(per)
		let a = denominator
		let b = p
		while (b !== 0n) {
			const t = a % b
			a = b
			b = t
		}
		denominator = (denominator * p) / a
	}
	let numerator = 0n
	if (uniformPer !== null && uniformPer > 0) {
		for (const { qty, price } of lines) {
			assertMicro(qty, 'qty')
			assertMicro(price, 'price')
			if (qty < 0 || price < 0) throw new RangeError('qty and price must not be negative')
			if (qty !== 0 && price !== 0) numerator += BigInt(qty) * BigInt(price)
		}
		return { numerator, denominator }
	}
	for (const { qty, price, per } of lines) {
		assertMicro(qty, 'qty')
		assertMicro(price, 'price')
		if (qty < 0 || price < 0) throw new RangeError('qty and price must not be negative')
		if (qty !== 0 && price !== 0) {
			numerator += BigInt(qty) * BigInt(price) * (denominator / BigInt(per))
		}
	}
	return { numerator, denominator }
}

/** The cost before markup, rounded up once: a 1-token step at 11 000 µ$/M costs 1 µ$, never 0. */
export function baseMicroUsd(cost: ExactCost): number {
	return toSafe(ceilDiv(cost.numerator, cost.denominator), 'base cost')
}

/** What the org pays: the exact cost × markup, rounded up once (12 500 bps on 3 µ$ is 4 µ$). */
export function chargeMicroUsd(cost: ExactCost, markupBps: number): number {
	assertMicro(markupBps, 'markup')
	if (markupBps < 0) throw new RangeError('markup must not be negative')
	return toSafe(ceilDiv(cost.numerator * BigInt(markupBps), cost.denominator * BPS), 'charge')
}

/** Token prices in micro-USD per million tokens, as `model_catalog.price` stores them. */
export interface TokenPrice {
	input: number
	cachedInput: number
	output: number
	/** USD per million cache-write tokens; falls back to the input rate when absent. */
	cacheWrite?: number
}

/** A model step's exact cost. Cached input is part of `input`. */
export function tokenCost(
	usage: { input: number; cachedInput: number; output: number; cacheWrite?: number },
	price: TokenPrice,
): ExactCost {
	const per = Number(PER_MILLION)
	const cached = Math.min(usage.cachedInput, usage.input)
	const written = Math.min(usage.cacheWrite ?? 0, Math.max(0, usage.input - cached))
	return exactCost([
		{ qty: usage.input - cached - written, price: price.input, per },
		{ qty: cached, price: price.cachedInput, per },
		{ qty: written, price: price.cacheWrite ?? price.input, per },
		{ qty: usage.output, price: price.output, per },
	])
}

/** Exact decimal string → integer in units of 10^-scale, without a float multiply. */
function parseDecimal(value: string | number, scale: number, what: string, round = false): number {
	const text = typeof value === 'number' ? numberText(value) : value.trim()
	const match = DECIMAL_RE.exec(text)
	if (!match) throw new RangeError(`${what} is not a decimal amount: ${value}`)
	const [, sign, whole, frac = ''] = match
	const extra = frac.slice(scale)
	if (!round && NONZERO_DIGIT_RE.test(extra))
		throw new RangeError(`${what} has more precision than ${scale} decimal places: ${value}`)
	// Rounds half away from zero on the first dropped digit.
	const up = round && extra !== '' && extra[0]! >= '5' ? 1n : 0n
	const units = BigInt(whole! + frac.slice(0, scale).padEnd(scale, '0')) + up
	return toSafe(sign ? -units : units, what)
}

/** A number's shortest round-trip decimal text, without exponent notation. */
function numberText(n: number) {
	if (!Number.isFinite(n)) throw new RangeError(`Expected a finite amount, got ${n}`)
	const text = String(n)
	return EXPONENT_RE.test(text) ? n.toFixed(20).replace(TRAILING_DECIMAL_ZEROS_RE, '') : text
}

/** A USD amount (decimal string, or a float from an API) to micro-USD, parsed exactly. */
export function usdToMicroUsd(usd: string | number): number {
	return parseDecimal(usd, 6, 'USD amount')
}

/**
 * A USD amount of any precision rounded to the nearest micro-USD: AI Gateway cost estimates and caps. Only for
 * comparison (reconcile, caps), never for a charge.
 */
export function estimateToMicroUsd(usd: string | number): number {
	return parseDecimal(usd, 6, 'USD estimate', true)
}

/** A Unified Billing amount in **cents** to micro-USD (×10 000). `"1250"` cents is $12.50. */
export function centsToMicroUsd(cents: string | number): number {
	return parseDecimal(cents, 4, 'cents amount')
}

/** Micro-USD to cents as an exact decimal string (`12_500_000` → `"1250"`, `1` → `"0.0001"`). */
export function microUsdToCents(micro: number): string {
	return decimalText(assertMicro(micro), 4)
}

/** Micro-USD to USD as an exact decimal string (`1_500_000` → `"1.5"`). */
export function microUsdToUsd(micro: number): string {
	return decimalText(assertMicro(micro), 6)
}

function decimalText(units: number, scale: number) {
	const sign = units < 0 ? '-' : ''
	const digits = String(Math.abs(units)).padStart(scale + 1, '0')
	const whole = digits.slice(0, -scale)
	const frac = digits.slice(-scale).replace(TRAILING_FRAC_ZEROS_RE, '')
	return `${sign}${whole}${frac ? `.${frac}` : ''}`
}

/**
 * A charge for display: cents when it is zero or at least a cent, else enough digits to show it is not zero.
 * Rounds half-even only here, at display time.
 */
export function formatMicroUsd(micro: number): string {
	assertMicro(micro)
	const abs = Math.abs(micro)
	const digits = abs === 0 || abs >= MICRO_PER_CENT ? 2 : abs >= 100 ? 4 : 6
	const step = 10 ** (6 - digits)
	const q = Math.floor(abs / step)
	const r = abs - q * step
	const rounded = r * 2 > step || (r * 2 === step && q % 2 === 1) ? q + 1 : q
	return `${micro < 0 ? '-' : ''}$${decimalText(rounded * step, 6).replace(
		FORMAT_DECIMAL_RE,
		(_, w: string, f = '') => `${w}.${f.padEnd(digits, '0')}`,
	)}`
}
