import { describe, expect, it } from 'vitest'
import {
	byokLiveApi,
	byokModelOptions,
	byokModelProblem,
	byokProvidersOf,
	byokSpeechApi,
} from './index'

const UNIFIED = 'https://gateway.ai.cloudflare.com/v1/acct/gw/compat'

describe('byokModelOptions', () => {
	it('lists every suggestion, those with a key first', () => {
		const options = byokModelOptions({ kind: 'tts', activeProviders: new Set(['google']) })
		expect(options.slice(0, 2).map((m) => m.provider)).toEqual(['google', 'google'])
		expect(options.slice(0, 2).map((m) => m.hasKey)).toEqual([true, true])
		expect(options.slice(2).every((m) => !m.hasKey && m.provider !== 'google')).toBe(true)
		expect(new Set(options.map((m) => m.provider))).toEqual(
			new Set(['google', 'openai', 'minimax']),
		)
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
		['tts', 'cfgateway/openai/tts-1', UNIFIED, null],
		['tts', 'cfgateway/tts-1', UNIFIED.replace('compat', 'openai'), 'openai'],
		['tts', 'anthropic/claude-opus-5-6', null, null],
		['tts', 'minimax/speech-2.8-hd', null, 'minimax'],
		['tts', 'minimax/speech-2.8-hd', 'https://api-us.minimax.io/v1', 'minimax'],
		['tts', 'minimax/speech-2.8-hd', UNIFIED, null],
		['stt', 'minimax/speech-2.8-hd', null, null],
		['tts', '@cf/deepgram/aura-1', null, null],
	] as const)('%s %s at %s → %s', (kind, modelId, baseUrl, api) => {
		expect(byokSpeechApi({ kind, modelId, baseUrl })).toBe(api)
	})
})

describe('byokModelProblem', () => {
	const providers = byokProvidersOf([
		...['openai', 'groq', 'anthropic', 'minimax'].map((provider) => ({
			provider,
			status: 'active',
			baseUrl: null,
		})),
		{ provider: 'cfgateway', status: 'active', baseUrl: UNIFIED },
		{ provider: 'old-gateway', status: 'active', baseUrl: UNIFIED.replace('compat', 'openai') },
	])
	it('accepts any model of a provider with a key', () => {
		for (const [kind, modelId] of [
			['chat', 'openai/some-future-model'],
			['chat', 'custom-groq/llama'],
			['tts', 'groq/playai-tts'],
			['tts', 'minimax/speech-2.8-hd'],
			['stt', 'openai/gpt-transcribe'],
			['chat', 'cfgateway/anthropic/some-model'],
			['chat', 'cfgateway/workers-ai/@cf/meta/some-model'],
			['chat', 'old-gateway/some-model'],
		] as const)
			expect(byokModelProblem({ kind, modelId, ...providers })).toBeNull()
	})

	it('says what is wrong otherwise', () => {
		const problem = (kind: 'chat' | 'tts' | 'stt', modelId: string) =>
			byokModelProblem({ kind, modelId, ...providers })
		expect(problem('chat', 'google/gemini-3.8-flash')).toContain('needs an active Google key')
		expect(problem('tts', 'anthropic/claude-opus-5-6')).toContain(
			'cannot use it for text-to-speech',
		)
		expect(problem('stt', 'minimax/speech-2.8-hd')).toContain('cannot use it for speech-to-text')
		expect(problem('stt', '@cf/test/gone')).toBe('That speech-to-text model is not offered.')
		expect(problem('chat', 'cfgateway/some-model')).toContain('cfgateway/openai/some-model')
		expect(problem('tts', 'cfgateway/openai/some-voice')).toContain('chat models only')
		expect(problem('chat', 'dynamic/route')).toBe('That chat model is not offered.')
	})

	it('validates live voice models', () => {
		expect(byokModelProblem({ kind: 'live', modelId: 'openai/gpt-4o', ...providers })).toContain(
			'cannot use it for live voice',
		)
		expect(
			byokModelProblem({ kind: 'live', modelId: 'openai/gpt-realtime', ...providers }),
		).toBeNull()
	})
})

describe('byokLiveApi', () => {
	it.each([
		['google/gemini-2.5-flash-native-audio-preview-12-2025', null, 'google-live'],
		['google/gemini-live-1', null, 'google-live'],
		['google/gemini-4-live', null, 'google-live'],
		['google/gemini-2.5-flash', null, null],
		['openai/gpt-realtime', null, 'openai-realtime'],
		['openai/gpt-realtime-mini', null, 'openai-realtime'],
		['openai/gpt-live', null, 'openai-live'],
		['openai/gpt-live-1.2', null, 'openai-live'],
		['custom/gpt-live-1.2', 'https://voice.example.com/v1', 'openai-realtime'],
		['openai/gpt-4o-realtime-preview', null, 'openai-realtime'],
		['openai/gpt-4o', null, null],
		['custom/realtime-voice', 'https://voice.example.com/v1', 'openai-realtime'],
		['cfgateway/openai/gpt-realtime', UNIFIED, null],
		['anthropic/claude-opus-5-6', null, null],
		['minimax/MiniMax-M4', null, null],
	] as const)('%s at %s → %s', (modelId, baseUrl, api) => {
		expect(byokLiveApi({ modelId, baseUrl })).toBe(api)
	})
})
