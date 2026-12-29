import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { baseSettingsResponse, offeredModel, VERSION_META } from '../src/settings-response'

describe('settings-response schemas', () => {
	it('defaults version, efforts, and effort when parsing an older agent payload', () => {
		const legacyPayload = {
			models: [
				{
					id: 'anthropic/claude-sonnet-4-5',
					label: 'Claude Sonnet 4.5',
					price: { input: 3, cachedInput: 0.3, output: 15 },
					contextWindow: 200_000,
					deprecationDate: null,
				},
			],
			catalog: {
				source: 'seed' as const,
				fetchedAt: null,
				lastError: null,
				lastAttemptAt: null,
			},
			ttsModels: [
				{
					id: 'openai/tts-1',
					label: 'TTS 1',
					price: { usd: 15, unit: '1M chars' },
					speakers: ['alloy'],
				},
			],
			sttModels: [{ id: 'openai/whisper-1', label: 'Whisper', price: null }],
		}

		const parsed = baseSettingsResponse.parse(legacyPayload)

		expect(parsed.version).toBeNull()
		expect(parsed.models[0]?.efforts).toEqual([])
		expect(parsed.models[0]?.effort).toBeNull()
		expect(VERSION_META).toBe('hare-version')
	})

	it('preserves explicit version and reasoning effort fields and supports .extend()', () => {
		const extended = baseSettingsResponse.extend({
			customFlag: z.boolean().default(false),
		})

		const parsed = extended.parse({
			models: [
				offeredModel.parse({
					id: 'openai/gpt-5',
					label: 'GPT-5',
					price: null,
					contextWindow: null,
					deprecationDate: null,
					efforts: ['low', 'high'],
					effort: 'high',
				}),
			],
			catalog: {
				source: 'live',
				fetchedAt: 1_700_000_000_000,
				lastError: null,
				lastAttemptAt: 1_700_000_000_000,
			},
			ttsModels: [],
			sttModels: [],
			version: { id: 'v1', tag: '2026.12.29', timestamp: '2026-12-29T00:00:00Z' },
		})

		expect(parsed.version).toEqual({
			id: 'v1',
			tag: '2026.12.29',
			timestamp: '2026-12-29T00:00:00Z',
		})
		expect(parsed.models[0]?.efforts).toEqual(['low', 'high'])
		expect(parsed.models[0]?.effort).toBe('high')
		expect(parsed.customFlag).toBe(false)
	})
})
