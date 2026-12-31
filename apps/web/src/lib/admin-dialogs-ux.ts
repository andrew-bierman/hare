// Pure validation and live preview helpers for Admin Grant Credits and Caps & Markup dialogs.
import { formatMicroUsd } from '@hare/kit/browser'

const USD_AMOUNT_RE = /^\d+(?:\.\d+)?$/
const NONZERO_DIGIT_RE = /[1-9]/

/** Parses a USD string (up to 6 non-zero decimal places) into micro-USD, or null if invalid. */
export function parseUsdToMicroUsd(raw: string): number | null {
	const trimmed = raw.trim()
	if (!trimmed || !USD_AMOUNT_RE.test(trimmed)) return null
	const [wholeStr = '0', fracStr = ''] = trimmed.split('.')
	if (NONZERO_DIGIT_RE.test(fracStr.slice(6))) return null
	const whole = Number(wholeStr)
	const frac = Number(fracStr.slice(0, 6).padEnd(6, '0'))
	const total = whole * 1_000_000 + frac
	if (!Number.isSafeInteger(total)) return null
	return total
}

/** Validates a grant amount (> $0, max 6 decimals) and computes the resulting balance preview. */
export function evaluateGrantPreview(options: {
	rawAmount: string
	currentBalanceMicroUsd: number
}): {
	error: string | null
	deltaMicroUsd: number | null
	resultingBalanceText: string | null
} {
	const trimmed = options.rawAmount.trim()
	if (!trimmed) return { error: null, deltaMicroUsd: null, resultingBalanceText: null }
	const micro = parseUsdToMicroUsd(trimmed)
	if (micro === null) {
		return {
			error: 'Enter a positive USD amount with up to 6 decimal places.',
			deltaMicroUsd: null,
			resultingBalanceText: null,
		}
	}
	if (micro <= 0) {
		return {
			error: 'Grant amount must be greater than $0.',
			deltaMicroUsd: null,
			resultingBalanceText: null,
		}
	}
	const nextBalance = options.currentBalanceMicroUsd + micro
	if (!Number.isSafeInteger(nextBalance)) {
		return {
			error: 'Amount is too large.',
			deltaMicroUsd: null,
			resultingBalanceText: null,
		}
	}
	return {
		error: null,
		deltaMicroUsd: micro,
		resultingBalanceText: `${formatMicroUsd(options.currentBalanceMicroUsd)} → ${formatMicroUsd(nextBalance)} USD`,
	}
}

/** Validates optional daily cap USD and basis-points markup and returns a live multiplier preview. */
export function evaluateCapsMarkupPreview(options: { rawCapUsd: string; rawMarkupBps: string }): {
	capError: string | null
	markupError: string | null
	markupMultiplierText: string | null
} {
	let capError: string | null = null
	const trimmedCap = options.rawCapUsd.trim()
	if (trimmedCap) {
		const micro = parseUsdToMicroUsd(trimmedCap)
		if (micro === null) {
			capError = 'Enter a non-negative USD amount with up to 6 decimal places, or leave empty.'
		}
	}

	const trimmedBps = options.rawMarkupBps.trim()
	if (!trimmedBps) {
		return { capError, markupError: null, markupMultiplierText: null }
	}
	const bps = Number(trimmedBps)
	if (!Number.isInteger(bps) || bps < 0) {
		return {
			capError,
			markupError: 'Enter a whole number of basis points (e.g. 10000 for 1.00×).',
			markupMultiplierText: null,
		}
	}
	if (!Number.isSafeInteger(bps) || bps < 10_000 || bps > 1_000_000) {
		return {
			capError,
			markupError: 'Markup must be between 10,000 bps (1.00×) and 1,000,000 bps (100.00×).',
			markupMultiplierText: null,
		}
	}
	const pctAboveCost = ((bps - 10_000) / 100).toFixed(bps % 100 === 0 ? 0 : 2)
	const suffix = bps === 10_000 ? 'at cost' : `+${pctAboveCost}% markup`
	return {
		capError,
		markupError: null,
		markupMultiplierText: `${(bps / 10_000).toFixed(2)}× (${suffix})`,
	}
}
