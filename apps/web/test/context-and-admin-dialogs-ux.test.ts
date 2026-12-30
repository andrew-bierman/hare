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

describe('Context meter tones, headroom, and usage breakdown', () => {
	it('classifies normal, warning, and critical utilization thresholds accurately', () => {
		expect(contextFillTone(0, 100_000)).toBe('normal')
		expect(contextFillTone(74_999, 100_000)).toBe('normal')
		expect(contextFillTone(75_000, 100_000)).toBe('warning')
		expect(contextFillTone(90_000, 100_000)).toBe('critical')
		expect(contextFillTone(500, 0)).toBe('normal')
	})

	it('renders warning/critical tone, remaining tokens, compaction headroom, and usage breakdown', () => {
		const html = renderToStaticMarkup(
			createElement(
				Context,
				{
					usedTokens: 80_000,
					maxTokens: 100_000,
					modelLabel: 'anthropic/claude-sonnet-4',
					compactAfterTokens: 90_000,
					usage: {
						inputTokens: 12_000,
						inputTokenDetails: {
							noCacheTokens: 4_000,
							cacheReadTokens: 8_000,
							cacheWriteTokens: 0,
						},
						outputTokens: 1_500,
						outputTokenDetails: {
							textTokens: 1_000,
							reasoningTokens: 2_000,
						},
						totalTokens: 13_500,
					},
				},
				createElement(ContextTrigger),
				createElement(ContextContentHeader),
				createElement(ContextContentBody, null, createElement(ContextModelInfo)),
			),
		)
		expect(html).toContain('data-context-tone="warning"')
		expect(html).toContain('80%')
		expect(html).toContain('20K left')
		expect(html).toContain('Compacts in 10K')
		expect(html).toContain('Cached input')
		expect(html).toContain('8K')
		expect(html).toContain('Reasoning')
		expect(html).toContain('2K')
	})
})

describe('admin dialogs validation and live previews', () => {
	it('parses USD strings to exact micro-USD up to 6 decimal places', () => {
		expect(parseUsdToMicroUsd('10')).toBe(10_000_000)
		expect(parseUsdToMicroUsd('0.000001')).toBe(1)
		expect(parseUsdToMicroUsd('12.345678')).toBe(12_345_678)
		expect(parseUsdToMicroUsd('1.1234567')).toBeNull()
		expect(parseUsdToMicroUsd('-5')).toBeNull()
		expect(parseUsdToMicroUsd('abc')).toBeNull()
	})

	it('evaluates grant previews and rejects zero or malformed amounts', () => {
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
	})

	it('evaluates caps & markup presets and catches out-of-range basis points', () => {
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
