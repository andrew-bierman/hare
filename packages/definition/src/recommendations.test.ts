import { DEFAULT_CHAT_MODEL_ID } from '@hare/kit/browser'
import { describe, expect, it } from 'vitest'
import type { CatalogModel } from './api-v1'
import {
	applyModelRecommendations,
	hasRecommendationDiff,
	overflowWarningForField,
	recommendationForField,
	recommendationHint,
	recommendModelSettings,
} from './recommendations'
import { parseDefinition } from './schema'

function chatModel(overrides: Partial<CatalogModel> = {}): CatalogModel {
	return {
		id: 'openai/gpt-4o',
		label: 'GPT-4o',
		price: { input: 2_500_000, output: 10_000_000 },
		contextWindow: 128_000,
		maxOutputTokens: 16_384,
		supportsReasoning: true,
		efforts: ['low', 'medium', 'high'],
		voices: [],
		deprecationDate: null,
		...overrides,
	}
}

describe('recommendModelSettings', () => {
	it('scales recommendations and ranges for a small 32k model', () => {
		const rec = recommendModelSettings(
			chatModel({
				id: '@cf/qwen/qwen2.5-32b',
				label: 'Qwen 32B',
				contextWindow: 32_000,
				maxOutputTokens: 4_096,
				supportsReasoning: false,
				efforts: [],
			}),
		)

		expect(rec.memory.maxTokens).toEqual({ recommended: 1_000, min: 100, max: 4_800 })
		expect(rec.session.compactAfterTokens).toEqual({
			recommended: 20_000,
			min: 4_000,
			max: 32_000,
		})
		expect(rec.session.keepRecentTokens).toEqual({
			recommended: 5_000,
			min: 1_000,
			max: 16_000,
		})
		expect(rec.session.overflowGuardTokens).toEqual({
			recommended: 25_000,
			min: 0,
			max: 32_000,
		})
		expect(rec.model.sampling.maxOutputTokens).toEqual({
			recommended: 4_096,
			min: 64,
			max: 4_096,
		})
		expect(rec.model.sampling.temperature).toEqual({
			recommended: 0.7,
			min: 0,
			max: 2,
		})
		expect(rec.model.reasoningEffort).toEqual({
			supported: false,
			disabled: true,
			efforts: [],
			recommended: 'provider-default',
		})
	})

	it('scales recommendations for a 1M context model within schema bounds', () => {
		const rec = recommendModelSettings(
			chatModel({
				id: 'google/gemini-2.5-pro',
				label: 'Gemini 2.5 Pro',
				contextWindow: 1_000_000,
				maxOutputTokens: 65_536,
				supportsReasoning: true,
				efforts: ['low', 'medium', 'high'],
			}),
		)

		expect(rec.memory.maxTokens).toEqual({ recommended: 16_000, min: 100, max: 16_000 })
		expect(rec.session.compactAfterTokens).toEqual({
			recommended: 625_000,
			min: 4_000,
			max: 1_000_000,
		})
		expect(rec.session.keepRecentTokens).toEqual({
			recommended: 156_000,
			min: 1_000,
			max: 500_000,
		})
		expect(rec.session.overflowGuardTokens).toEqual({
			recommended: 781_000,
			min: 0,
			max: 1_000_000,
		})
		expect(rec.model.sampling.maxOutputTokens).toEqual({
			recommended: 65_536,
			min: 64,
			max: 65_536,
		})
		expect(rec.model.sampling.temperature).toEqual({
			recommended: null,
			min: 0,
			max: 2,
		})
		expect(rec.model.reasoningEffort).toEqual({
			supported: true,
			disabled: false,
			efforts: ['low', 'medium', 'high'],
			recommended: 'medium',
		})
	})

	it('caps Anthropic temperature max at 1 and picks lowest non-none effort if medium absent', () => {
		const rec = recommendModelSettings(
			chatModel({
				id: 'anthropic/claude-sonnet-4-5',
				label: 'Claude Sonnet 4.5',
				contextWindow: 200_000,
				maxOutputTokens: 64_000,
				supportsReasoning: true,
				efforts: ['low', 'high'],
			}),
		)

		expect(rec.model.sampling.temperature).toEqual({
			recommended: null,
			min: 0,
			max: 1,
		})
		expect(rec.model.reasoningEffort).toEqual({
			supported: true,
			disabled: false,
			efforts: ['low', 'high'],
			recommended: 'low',
		})
	})

	it('falls back to schema defaults when model is unknown or contextWindow is null', () => {
		const rec = recommendModelSettings(null)
		expect(rec.memory.maxTokens).toEqual({ recommended: 4_000, min: 100, max: 16_000 })
		expect(rec.session.compactAfterTokens).toEqual({
			recommended: 80_000,
			min: 4_000,
			max: 2_000_000,
		})
		expect(rec.session.keepRecentTokens).toEqual({
			recommended: 20_000,
			min: 1_000,
			max: 1_000_000,
		})
		expect(rec.session.overflowGuardTokens).toEqual({
			recommended: 100_000,
			min: 0,
			max: 2_000_000,
		})
		expect(rec.model.sampling.maxOutputTokens).toEqual({
			recommended: null,
			min: 64,
			max: 131_072,
		})
		expect(rec.model.reasoningEffort.disabled).toBe(true)
	})
})

describe('overflowWarningForField', () => {
	const small = chatModel({
		id: '@cf/qwen/qwen2.5-32b',
		label: 'Qwen 32B',
		contextWindow: 32_000,
		maxOutputTokens: 4_096,
		supportsReasoning: false,
		efforts: [],
	})

	it('warns when compaction or memory exceeds the model context window or max', () => {
		expect(
			overflowWarningForField({
				path: 'session.compactAfterTokens',
				value: 80_000,
				model: small,
			}),
		).toContain("Exceeds Qwen 32B's context window (32,000 tokens)")

		expect(
			overflowWarningForField({
				path: 'memory.maxTokens',
				value: 8_000,
				model: small,
			}),
		).toContain('Exceeds recommended maximum (4,800 tokens)')

		expect(
			overflowWarningForField({
				path: 'session.compactAfterTokens',
				value: 20_000,
				model: small,
			}),
		).toBeNull()
	})

	it('warns when maxOutputTokens exceeds max output or context window', () => {
		expect(
			overflowWarningForField({
				path: 'model.sampling.maxOutputTokens',
				value: 8_192,
				model: small,
			}),
		).toContain("Exceeds Qwen 32B's max output (4,096 tokens)")
	})

	it('warns when temperature exceeds Anthropic max of 1', () => {
		const claude = chatModel({
			id: 'anthropic/claude-sonnet-4-5',
			label: 'Claude Sonnet 4.5',
			contextWindow: 200_000,
		})
		expect(
			overflowWarningForField({
				path: 'model.sampling.temperature',
				value: 1.5,
				model: claude,
			}),
		).toContain("Exceeds Claude Sonnet 4.5's maximum (1)")
	})
})

describe('applyModelRecommendations & helpers', () => {
	it('applies recommendations non-destructively and detects diffs', () => {
		const def = parseDefinition({
			name: 'A',
			model: { id: DEFAULT_CHAT_MODEL_ID },
			instructions: 'Be helpful.',
		})
		const small = chatModel({
			id: '@cf/qwen/qwen2.5-32b',
			label: 'Qwen 32B',
			contextWindow: 32_000,
			maxOutputTokens: 4_096,
			supportsReasoning: false,
			efforts: [],
		})
		expect(hasRecommendationDiff(def, small)).toBe(true)
		const applied = applyModelRecommendations(def, small)
		expect(applied.memory.maxTokens).toBe(1_000)
		expect(applied.session.compactAfterTokens).toBe(20_000)
		expect(applied.session.keepRecentTokens).toBe(5_000)
		expect(applied.session.overflowGuardTokens).toBe(25_000)
		expect(applied.model.sampling.maxOutputTokens).toBe(4_096)
		expect(applied.model.sampling.temperature).toBe(0.7)
		expect(applied.model.reasoningEffort).toBe('provider-default')
		expect(hasRecommendationDiff(applied, small)).toBe(false)
	})

	it('formats recommendation hints and looks up fields', () => {
		const rec = recommendModelSettings(chatModel())
		const compactRec = recommendationForField(rec, 'session.compactAfterTokens')
		expect(compactRec).not.toBeNull()
		expect(recommendationHint(compactRec!, { unit: 'tokens' })).toBe(
			'Recommended: 80,000 tokens (range 4,000–128,000 tokens).',
		)
		expect(recommendationForField(rec, 'unknown.path')).toBeNull()
	})
})
