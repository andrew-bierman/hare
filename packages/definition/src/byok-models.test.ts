import { describe, expect, it } from 'vitest'
import { byokModelOptions, byokModelProblem, byokSpeechApi } from './index'

describe('byokModelOptions', () => {
	it('lists every suggestion, those with a key first', () => {
		const options = byokModelOptions({ kind: 'tts', activeProviders: new Set(['google']) })
		expect(options.map((m) => m.provider)).toEqual([
			'google',
			'google',
			'openai',
			'openai',
			'openai',
		])
		expect(options.map((m) => m.hasKey)).toEqual([true, true, false, false, false])
	})
})

describe('byokSpeechApi', () => {
	it.each([
		['tts', 'openai/tts-1', null, 'openai'],
		['stt', 'openai/whisper-1', null, 'openai'],
		['tts', 'google/gemini-3.8-flash-tts', null, 'google'],
		['stt', 'google/gemini-transcribe-live-1', null, 'google-live'],
		['stt', 'google/gemini-3.5-transcribe-live', null, 'google-live'],
		['stt', 'google/gemini-3.5-transcribe', null, null],
		['stt', 'groq/whisper-large-v3', 'https://api.groq.com/openai/v1', 'openai'],
		['tts', 'proxy/voice', 'https://proxy.example.com/anthropic', null],
		['tts', 'anthropic/claude-opus-5-6', null, null],
		['tts', 'minimax/speech-2.8-hd', null, null],
		['tts', '@cf/deepgram/aura-1', null, null],
	] as const)('%s %s at %s → %s', (kind, modelId, baseUrl, api) => {
		expect(byokSpeechApi({ kind, modelId, baseUrl })).toBe(api)
	})
})

describe('byokModelProblem', () => {
	const activeProviders = new Set(['openai', 'groq', 'anthropic'])
	it('accepts any model of a provider with a key', () => {
		for (const [kind, modelId] of [
			['chat', 'openai/some-future-model'],
			['chat', 'custom-groq/llama'],
			['tts', 'groq/playai-tts'],
			['stt', 'openai/gpt-transcribe'],
		] as const)
			expect(byokModelProblem({ kind, modelId, activeProviders })).toBeNull()
	})

	it('says what is wrong otherwise', () => {
		const problem = (kind: 'chat' | 'tts' | 'stt', modelId: string) =>
			byokModelProblem({ kind, modelId, activeProviders })
		expect(problem('chat', 'google/gemini-3.8-flash')).toContain('needs an active Google key')
		expect(problem('tts', 'anthropic/claude-opus-5-6')).toContain(
			'cannot use it for text-to-speech',
		)
		expect(problem('stt', '@cf/test/gone')).toBe('That speech-to-text model is not offered.')
		expect(problem('chat', 'dynamic/route')).toBe('That chat model is not offered.')
	})
})
