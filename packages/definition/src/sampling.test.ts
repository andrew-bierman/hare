import { describe, expect, it } from 'vitest'
import {
	effectivePromptCaching,
	effectiveSampling,
	ModelProviderOptions,
	ModelSampling,
	modelProviderOf,
	samplingProblem,
} from './sampling'
import { AgentDefinitionV1 } from './schema'

const EMPTY_SAMPLING = ModelSampling.parse({})
const EMPTY_PROVIDER_OPTIONS = ModelProviderOptions.parse({})

describe('modelProviderOf', () => {
	it('classifies workers-ai and gateway author prefixes', () => {
		expect(modelProviderOf('@cf/example/chat-model')).toBe('workers-ai')
		expect(modelProviderOf('@hf/example/chat-model')).toBe('workers-ai')
		expect(modelProviderOf('anthropic/example-model')).toBe('anthropic')
		expect(modelProviderOf('openai/example-model')).toBe('openai')
		expect(modelProviderOf('google/example-model')).toBe('google')
		expect(modelProviderOf('minimax/example-model')).toBe('minimax')
		expect(modelProviderOf('custom-minimax/example-model')).toBe('minimax')
		expect(modelProviderOf('deepseek/example-model')).toBe('other')
	})
})

describe('effectivePromptCaching', () => {
	it('maps provider family and sessionAffinity to effective caching mode', () => {
		expect(effectivePromptCaching({ modelId: '@cf/example/m', sessionAffinity: true })).toBe(
			'replica-affinity',
		)
		expect(effectivePromptCaching({ modelId: '@cf/example/m', sessionAffinity: false })).toBe('off')
		expect(effectivePromptCaching({ modelId: 'anthropic/example', sessionAffinity: true })).toBe(
			'implicit-breakpoints',
		)
		expect(effectivePromptCaching({ modelId: 'openai/example', sessionAffinity: false })).toBe(
			'automatic',
		)
		expect(effectivePromptCaching({ modelId: 'google/example', sessionAffinity: false })).toBe(
			'automatic',
		)
		expect(effectivePromptCaching({ modelId: 'deepseek/example', sessionAffinity: true })).toBe(
			'unsupported',
		)
	})
})

describe('AgentDefinitionV1 sampling & providerOptions', () => {
	it('defaults missing sampling and providerOptions for existing definitions', () => {
		const def = AgentDefinitionV1.parse({
			name: 'Helper',
			model: { id: '@cf/example/chat' },
			instructions: 'Be helpful.',
		})
		expect(def.model.sampling).toEqual(EMPTY_SAMPLING)
		expect(def.model.providerOptions).toEqual(EMPTY_PROVIDER_OPTIONS)
	})

	it('rejects cloudflare key in model.providerOptions', () => {
		const result = AgentDefinitionV1.safeParse({
			name: 'Helper',
			model: {
				id: '@cf/example/chat',
				providerOptions: { cloudflare: { metadata: { org: 'spoof' } } },
			},
			instructions: 'Be helpful.',
		})
		expect(result.success).toBe(false)
	})
})

describe('samplingProblem', () => {
	it('accepts default empty sampling and providerOptions', () => {
		expect(
			samplingProblem({
				modelId: '@cf/example/chat',
				label: 'Example',
				contextWindow: 128_000,
				sampling: EMPTY_SAMPLING,
				providerOptions: EMPTY_PROVIDER_OPTIONS,
			}),
		).toBeNull()
	})

	it('rejects topK on chat-completions run path', () => {
		const problem = samplingProblem({
			modelId: '@cf/example/chat',
			label: 'Example',
			contextWindow: 128_000,
			sampling: ModelSampling.parse({ topK: 40 }),
			providerOptions: EMPTY_PROVIDER_OPTIONS,
		})
		expect(problem).toContain('topK')
	})

	it('rejects vendor providerOptions on chat-completions run path and on mismatched provider', () => {
		const mismatch = samplingProblem({
			modelId: '@cf/example/chat',
			label: 'Example',
			contextWindow: 128_000,
			sampling: EMPTY_SAMPLING,
			providerOptions: ModelProviderOptions.parse({
				anthropic: { thinkingBudgetTokens: 2048 },
			}),
		})
		expect(mismatch).toContain('providerOptions.anthropic')
		expect(mismatch).toContain('does not apply')

		const runPath = samplingProblem({
			modelId: 'anthropic/example',
			label: 'Example Claude',
			contextWindow: 200_000,
			sampling: EMPTY_SAMPLING,
			providerOptions: ModelProviderOptions.parse({
				anthropic: { thinkingBudgetTokens: 2048 },
			}),
		})
		expect(runPath).toContain('provider-native transport')
	})

	it('rejects maxOutputTokens exceeding catalog contextWindow', () => {
		const problem = samplingProblem({
			modelId: 'openai/example',
			label: 'Example GPT',
			contextWindow: 8192,
			sampling: ModelSampling.parse({ maxOutputTokens: 16_384 }),
			providerOptions: EMPTY_PROVIDER_OPTIONS,
		})
		expect(problem).toContain('context window')
	})

	it('rejects maxOutputTokens exceeding the catalog max output', () => {
		const problem = samplingProblem({
			modelId: 'openai/example',
			label: 'Example GPT',
			contextWindow: 200_000,
			maxOutputTokens: 8192,
			sampling: ModelSampling.parse({ maxOutputTokens: 16_384 }),
			providerOptions: EMPTY_PROVIDER_OPTIONS,
		})
		expect(problem).toContain('maximum output tokens')
		expect(
			samplingProblem({
				modelId: 'openai/example',
				label: 'Example GPT',
				contextWindow: 200_000,
				maxOutputTokens: 8192,
				sampling: ModelSampling.parse({ maxOutputTokens: 8192 }),
				providerOptions: EMPTY_PROVIDER_OPTIONS,
			}),
		).toBeNull()
	})

	it('enforces Anthropic temperature, temp+topP, penalties, and seed constraints', () => {
		expect(
			samplingProblem({
				modelId: 'anthropic/example',
				label: 'Claude',
				contextWindow: 200_000,
				sampling: ModelSampling.parse({ temperature: 1.4 }),
				providerOptions: EMPTY_PROVIDER_OPTIONS,
			}),
		).toContain('0 and 1')

		expect(
			samplingProblem({
				modelId: 'anthropic/example',
				label: 'Claude',
				contextWindow: 200_000,
				sampling: ModelSampling.parse({ temperature: 0.7, topP: 0.9 }),
				providerOptions: EMPTY_PROVIDER_OPTIONS,
			}),
		).toContain('both temperature and topP')

		expect(
			samplingProblem({
				modelId: 'anthropic/example',
				label: 'Claude',
				contextWindow: 200_000,
				sampling: ModelSampling.parse({ presencePenalty: 0.5 }),
				providerOptions: EMPTY_PROVIDER_OPTIONS,
			}),
		).toContain('presencePenalty')

		expect(
			samplingProblem({
				modelId: 'anthropic/example',
				label: 'Claude',
				contextWindow: 200_000,
				sampling: ModelSampling.parse({ seed: 42 }),
				providerOptions: EMPTY_PROVIDER_OPTIONS,
			}),
		).toContain('seed')
	})
})

describe('effectiveSampling', () => {
	it('clamps maxOutputTokens to the catalog maximum when known', () => {
		const { settings, effective } = effectiveSampling({
			modelId: 'openai/example',
			contextWindow: 200_000,
			maxOutputTokens: 8192,
			sampling: ModelSampling.parse({ maxOutputTokens: 16_384 }),
		})
		expect(settings.maxOutputTokens).toBe(8192)
		expect(effective.maxOutputTokens).toBe(8192)
		expect(effective.clamped).toContain('maxOutputTokens 16384 → 8192')
	})

	it('clamps and strips unsupported parameters on an Anthropic fallback leg', () => {
		const sampling = ModelSampling.parse({
			temperature: 1.4,
			topP: 0.9,
			maxOutputTokens: 16_384,
			presencePenalty: 0.2,
			frequencyPenalty: 0.3,
			seed: 7,
			stopSequences: ['STOP'],
		})
		const { settings, effective } = effectiveSampling({
			modelId: 'anthropic/example',
			contextWindow: 8192,
			sampling,
		})
		expect(settings).toEqual({
			temperature: 1,
			maxOutputTokens: 8192,
			stopSequences: ['STOP'],
		})
		expect(effective.temperature).toBe(1)
		expect(effective.topP).toBeNull()
		expect(effective.presencePenalty).toBeNull()
		expect(effective.frequencyPenalty).toBeNull()
		expect(effective.seed).toBeNull()
		expect(effective.maxOutputTokens).toBe(8192)
		expect(effective.clamped.length).toBeGreaterThanOrEqual(5)
	})
})
