import { describe, expect, it } from 'vitest'
import { isGatewayModelId, VENDOR_MODELS } from '../src'

describe('vendor models', () => {
	it('names every chat, speech and transcription model once, by a provider-prefixed id', () => {
		for (const models of Object.values(VENDOR_MODELS)) {
			const ids = models.map((m) => m.id)
			expect(new Set(ids).size).toBe(ids.length)
			expect(ids.filter((id) => !isGatewayModelId(id))).toEqual([])
		}
	})

	it('covers the providers people hold keys for, in each kind they have an API for', () => {
		const providers = (kind: keyof typeof VENDOR_MODELS) =>
			new Set(VENDOR_MODELS[kind].map((m) => m.id.split('/')[0]))
		expect(providers('chat')).toEqual(new Set(['anthropic', 'openai', 'google', 'minimax']))
		expect(providers('tts')).toEqual(new Set(['openai', 'google', 'minimax']))
		expect(providers('stt')).toEqual(new Set(['openai', 'google']))
		expect(providers('live')).toEqual(new Set(['openai', 'google']))
	})

	it('gives every text-to-speech and live model voices, and nothing else any', () => {
		expect(VENDOR_MODELS.tts.every((m) => m.speakers.length > 0)).toBe(true)
		expect(VENDOR_MODELS.live.every((m) => m.speakers.length > 0)).toBe(true)
		expect([...VENDOR_MODELS.chat, ...VENDOR_MODELS.stt].every((m) => !m.speakers.length)).toBe(
			true,
		)
	})
})
