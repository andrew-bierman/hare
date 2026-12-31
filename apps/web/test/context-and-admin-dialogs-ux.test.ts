import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
	Context,
	ContextContentBody,
	ContextContentHeader,
	contextFillTone,
	ContextModelInfo,
	ContextTrigger,
} from '../src/components/ai-elements/context'
import {
	evaluateCapsMarkupPreview,
	evaluateGrantPreview,
	parseUsdToMicroUsd,
} from '../src/lib/admin-dialogs-ux'

describe('Context meter tones and headroom', () => {
	it('classifies normal, warning, and critical utilization thresholds accurately', () => {
		expect(contextFillTone(0, 100_000)).toBe('normal')
		expect(contextFillTone(74_999, 100_000)).toBe('normal')
		expect(contextFillTone(75_000, 100_000)).toBe('warning')
		expect(contextFillTone(90_000, 100_000)).toBe('critical')
		expect(contextFillTone(500, 0)).toBe('normal')
	})

	it('renders warning tone, remaining tokens, and compaction headroom', () => {
		const html = renderToStaticMarkup(
			createElement(
				Context,
				{
					usedTokens: 80_000,
					maxTokens: 100_000,
					modelLabel: 'anthropic/claude-sonnet-4',
					compactAfterTokens: 90_000,
				},
				createElement(ContextTrigger),
				createElement(ContextContentHeader),
				createElement(ContextContentBody, null, createElement(ContextModelInfo)),
			),
		)
		expect(html).toContain('data-context-tone="warning"')
		expect(html).toContain('80%')
		expect(html).toContain('20K left')
		expect(html).toContain('Compacts in ~10K')
	})

	it('hides compaction headroom when compactAfterTokens >= maxTokens', () => {
		const html = renderToStaticMarkup(
			createElement(
				Context,
				{
					usedTokens: 80_000,
					maxTokens: 100_000,
					compactAfterTokens: 200_000,
				},
				createElement(ContextContentHeader),
			),
		)
		expect(html).toContain('20K left')
		expect(html).not.toContain('Compacts in')
		expect(html).not.toContain('Compaction ready')
	})
})

describe('admin dialogs validation and live previews', () => {
	it('parses USD strings to exact micro-USD up to 6 non-zero decimal places', () => {
		expect(parseUsdToMicroUsd('10')).toBe(10_000_000)
		expect(parseUsdToMicroUsd('0.000001')).toBe(1)
		expect(parseUsdToMicroUsd('12.345678')).toBe(12_345_678)
		expect(parseUsdToMicroUsd('10.0000000')).toBe(10_000_000)
		expect(parseUsdToMicroUsd('10.12345600')).toBe(10_123_456)
		expect(parseUsdToMicroUsd('1.1234567')).toBeNull()
		expect(parseUsdToMicroUsd('-5')).toBeNull()
		expect(parseUsdToMicroUsd('abc')).toBeNull()
	})

	it('evaluates grant previews and rejects zero, overflow, or malformed amounts', () => {
		expect(evaluateGrantPreview({ rawAmount: '25.00', currentBalanceMicroUsd: 5_000_000 })).toEqual(
			{
				error: null,
				deltaMicroUsd: 25_000_000,
				resultingBalanceText: '$5.00 → $30.00 USD',
			},
		)
		expect(
			evaluateGrantPreview({ rawAmount: '0', currentBalanceMicroUsd: 5_000_000 }).error,
		).toContain('greater than $0')
		expect(
			evaluateGrantPreview({ rawAmount: '12.1234567', currentBalanceMicroUsd: 0 }).error,
		).toContain('6 decimal places')
		expect(
			evaluateGrantPreview({ rawAmount: '9007199254', currentBalanceMicroUsd: 5_000_000 }),
		).toEqual({
			error: 'Amount is too large.',
			deltaMicroUsd: null,
			resultingBalanceText: null,
		})
	})

	it('evaluates caps & markup and catches out-of-range basis points', () => {
		expect(evaluateCapsMarkupPreview({ rawCapUsd: '', rawMarkupBps: '10000' })).toEqual({
			capError: null,
			markupError: null,
			markupMultiplierText: '1.00× (at cost)',
		})
		expect(evaluateCapsMarkupPreview({ rawCapUsd: '50.00', rawMarkupBps: '12500' })).toEqual({
			capError: null,
			markupError: null,
			markupMultiplierText: '1.25× (+25% markup)',
		})
		expect(evaluateCapsMarkupPreview({ rawCapUsd: '', rawMarkupBps: '1e4' })).toEqual({
			capError: null,
			markupError: null,
			markupMultiplierText: '1.00× (at cost)',
		})
		expect(evaluateCapsMarkupPreview({ rawCapUsd: '', rawMarkupBps: '+12500' })).toEqual({
			capError: null,
			markupError: null,
			markupMultiplierText: '1.25× (+25% markup)',
		})
		expect(evaluateCapsMarkupPreview({ rawCapUsd: '', rawMarkupBps: '1000000' })).toEqual({
			capError: null,
			markupError: null,
			markupMultiplierText: '100.00× (+9900% markup)',
		})
		const invalid = evaluateCapsMarkupPreview({ rawCapUsd: '-1', rawMarkupBps: '9000' })
		expect(invalid.capError).toContain('non-negative')
		expect(invalid.markupError).toContain('between 10,000')
		expect(
			evaluateCapsMarkupPreview({ rawCapUsd: '', rawMarkupBps: '1000001' }).markupError,
		).toContain('1,000,000')
	})
})
