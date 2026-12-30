import { ModelProviderOptions } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
	ProviderOptionsFieldView,
	StopSequencesFieldView,
} from '../src/components/agent-settings/sampling-fields'
import {
	countCustomizedSamplingFields,
	matchingSamplingPreset,
	SAMPLING_PRESETS,
	samplingPresetValues,
} from '../src/lib/authoring-ux'

describe('sampling presets and customized counter', () => {
	const defaults = {
		temperature: null,
		topP: null,
		maxOutputTokens: null,
		presencePenalty: null,
		frequencyPenalty: null,
		seed: null,
	}

	it('counts customized sampling fields and matches preset profiles', () => {
		expect(countCustomizedSamplingFields(defaults)).toBe(0)
		expect(matchingSamplingPreset(defaults)).toBeNull()

		const deterministic = { ...defaults, temperature: 0 }
		expect(countCustomizedSamplingFields(deterministic)).toBe(1)
		expect(matchingSamplingPreset(deterministic)).toBe('deterministic')

		const balanced = { ...defaults, temperature: 0.7, topP: 0.9, maxOutputTokens: 4096 }
		expect(countCustomizedSamplingFields(balanced)).toBe(3)
		expect(matchingSamplingPreset(balanced)).toBe('balanced')

		const creative = { ...defaults, temperature: 1.1, topP: 0.95 }
		expect(countCustomizedSamplingFields(creative)).toBe(2)
		expect(matchingSamplingPreset(creative)).toBe('creative')

		const custom = { ...defaults, temperature: 0.4, topP: 0.9 }
		expect(matchingSamplingPreset(custom)).toBeNull()
	})

	it('applies presets without violating Anthropic temperature and topP rules', () => {
		const anthropicModel = 'anthropic/claude-sonnet-4'
		const creative = SAMPLING_PRESETS.find((preset) => preset.id === 'creative')
		const balanced = SAMPLING_PRESETS.find((preset) => preset.id === 'balanced')
		expect(creative).toBeDefined()
		expect(balanced).toBeDefined()
		if (!creative || !balanced) return

		expect(samplingPresetValues(creative, anthropicModel)).toEqual({
			temperature: 1,
			topP: null,
		})
		expect(samplingPresetValues(balanced, anthropicModel)).toEqual({
			temperature: 0.7,
			topP: null,
		})
		expect(samplingPresetValues(creative, 'openai/gpt-5')).toEqual({
			temperature: 1.1,
			topP: 0.95,
		})

		expect(
			matchingSamplingPreset({ ...defaults, temperature: 1, topP: null }, anthropicModel),
		).toBe('creative')
		expect(
			matchingSamplingPreset({ ...defaults, temperature: 0.7, topP: null }, anthropicModel),
		).toBe('balanced')
	})
})

describe('sampling-fields presets and capacity SSR markup', () => {
	it('renders capacity counter and Clear all when multiple stop sequences exist', () => {
		const single = renderToStaticMarkup(
			createElement(StopSequencesFieldView, {
				idPrefix: 's',
				value: ['STOP'],
				onChange: () => undefined,
			}),
		)
		expect(single).toContain('1 / 4')
		expect(single).not.toContain('Clear all')

		const multi = renderToStaticMarkup(
			createElement(StopSequencesFieldView, {
				idPrefix: 's',
				value: ['STOP', 'END'],
				onChange: () => undefined,
			}),
		)
		expect(multi).toContain('2 / 4')
		expect(multi).toContain('Clear all')
	})

	it('renders thinking budget quick presets for Anthropic and Google models', () => {
		const anthropic = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'anthropic/claude-sonnet-4',
				value: ModelProviderOptions.parse({ anthropic: { thinkingBudgetTokens: 8_192 } }),
				onChange: () => undefined,
			}),
		)
		expect(anthropic).toContain('Thinking budget presets')
		expect(anthropic).toContain('>8K<')
		expect(anthropic).toContain('>32K<')

		const google = renderToStaticMarkup(
			createElement(ProviderOptionsFieldView, {
				modelId: 'google/gemini-2.5-pro',
				value: ModelProviderOptions.parse({ google: { thinkingBudget: 0 } }),
				onChange: () => undefined,
			}),
		)
		expect(google).toContain('Off (0)')
		expect(google).toContain('>16K<')
	})
})
