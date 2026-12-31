import { describe, expect, it } from 'vitest'
import { isGatewayModelId, vendorSpeakers, VENDOR_VOICE_MODELS } from '../src'

describe('vendor models', () => {
	it('names every speech, transcription and live model once, by a provider-prefixed id', () => {
		for (const models of Object.values(VENDOR_VOICE_MODELS)) {
			const ids = models.map((m) => m.id)
			expect(new Set(ids).size).toBe(ids.length)
			expect(ids.filter((id) => !isGatewayModelId(id))).toEqual([])
		}
	})

	it('covers the providers people hold keys for, in each kind they have an API for', () => {
		const providers = (kind: keyof typeof VENDOR_VOICE_MODELS) =>
			new Set(VENDOR_VOICE_MODELS[kind].map((m) => m.id.split('/')[0]))
		expect(providers('tts')).toEqual(new Set(['openai', 'google', 'minimax']))
		expect(providers('stt')).toEqual(new Set(['openai', 'google']))
		expect(providers('live')).toEqual(new Set(['openai', 'google']))
	})

	it('gives every text-to-speech and live model voices, and nothing else any', () => {
		expect(VENDOR_VOICE_MODELS.tts.every((m) => m.speakers.length > 0)).toBe(true)
		expect(VENDOR_VOICE_MODELS.live.every((m) => m.speakers.length > 0)).toBe(true)
		expect(VENDOR_VOICE_MODELS.stt.every((m) => !m.speakers.length)).toBe(true)
	})

	it('gives a model released later the voices of its family', () => {
		for (const { id, speakers } of [...VENDOR_VOICE_MODELS.tts, ...VENDOR_VOICE_MODELS.live])
			expect(vendorSpeakers(id)).toEqual(speakers)
		expect(vendorSpeakers('google/next-tts')).toContain('Kore')
		expect(vendorSpeakers('groq/some-tts')).toEqual([])
	})
})
