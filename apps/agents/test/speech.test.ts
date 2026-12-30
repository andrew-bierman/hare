// The utterance transcriber and own-key speech clients, against a stub provider.
import type { TranscriptionModelV4 } from '@ai-sdk/provider'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ByokTTS, byokTranscription, UtteranceSTT } from '../src/speech'

const KEY = 'sk-speech-secret'
const leg = (provider: string, baseUrl?: string) =>
	({ kind: 'byok', provider, apiKey: KEY, baseUrl }) as const

/** 100 ms of 16 kHz PCM at a steady loudness, 0–1. */
const audio = (level: number) => new Int16Array(1600).fill(Math.round(level * 32_767)).buffer
const SPEECH = 0.2
const SILENCE = 0.001

describe('UtteranceSTT', () => {
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	function session(transcribe: (wav: Uint8Array) => Promise<string>) {
		const sent: Uint8Array[] = []
		const events: string[] = []
		const model = {
			provider: 'openai.transcription',
			doGenerate: async ({ audio: wav }: { audio: Uint8Array }) => {
				sent.push(wav)
				return { text: await transcribe(wav) }
			},
		} as unknown as TranscriptionModelV4
		const live = new UtteranceSTT({ modelId: 'openai/whisper-1', model }).createSession({
			onSpeechStart: () => events.push('start'),
			onUtterance: (text) => events.push(text),
			onFatalError: (error) => events.push(`fatal: ${error.message}`),
		})
		const feed = (level: number, times: number) => {
			for (let i = 0; i < times; i++) live.feed(audio(level))
		}
		return { live, feed, sent, events, settle: () => vi.advanceTimersByTimeAsync(0) }
	}

	it('sends each utterance as one WAV file, with the sound just before it', async () => {
		const { feed, sent, events, settle } = session(async () => ' hello ')
		feed(SILENCE, 20)
		feed(SPEECH, 10)
		feed(SILENCE, 7)
		await settle()
		expect(events).toEqual(['start', 'hello'])
		const wav = sent[0]!
		expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF')
		const seconds = (wav.byteLength - 44) / 32_000
		expect(seconds).toBeGreaterThan(1.7)
		expect(seconds).toBeLessThan(2.4)
	})

	it('ignores silence and clicks', async () => {
		const { feed, sent, events, settle } = session(async () => 'noise')
		feed(SILENCE, 30)
		feed(SPEECH, 1)
		feed(SILENCE, 30)
		await settle()
		expect(events).toEqual([])
		expect(sent).toEqual([])
	})

	it('ends the utterance when a muted microphone stops sending', async () => {
		const { feed, events } = session(async () => 'muted')
		feed(SPEECH, 5)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(events).toEqual(['start', 'muted'])
	})

	it('keeps utterances in the order they were spoken', async () => {
		let release: (text: string) => void = () => {}
		const first = new Promise<string>((resolve) => (release = resolve))
		const answers = [first, Promise.resolve('two')]
		const { feed, events, settle } = session(() => answers.shift()!)
		for (let i = 0; i < 2; i++) {
			feed(SPEECH, 5)
			feed(SILENCE, 7)
		}
		await settle()
		expect(events).toEqual(['start', 'start'])
		release('one')
		await settle()
		expect(events).toEqual(['start', 'start', 'one', 'two'])
	})

	it('drops one failed utterance, ends the call on a refused key, and never repeats the provider', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const failures = [500, 401]
		const { feed, events, settle } = session(async () => {
			throw Object.assign(new Error(`bad key ${KEY}`), { statusCode: failures.shift() })
		})
		const speak = async () => {
			feed(SPEECH, 5)
			feed(SILENCE, 7)
			await settle()
		}
		await speak()
		expect(events).toEqual(['start'])
		await speak()
		expect(events.at(-1)).toBe('fatal: Speech-to-text with openai/whisper-1 failed (HTTP 401)')
		await speak()
		expect(events).toHaveLength(3)
		expect(JSON.stringify([events, log.mock.calls])).not.toContain(KEY)
	})

	it('keeps transcribing after a handler throws on an utterance', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const heard: string[] = []
		const model = {
			provider: 'openai.transcription',
			doGenerate: async () => ({ text: `utterance ${heard.length + 1}` }),
		} as unknown as TranscriptionModelV4
		const live = new UtteranceSTT({ modelId: 'openai/whisper-1', model }).createSession({
			onUtterance: (text) => {
				heard.push(text)
				if (heard.length === 1) throw new Error('handler failed')
			},
		})
		for (let i = 0; i < 2; i++) {
			for (let j = 0; j < 5; j++) live.feed(audio(SPEECH))
			for (let j = 0; j < 7; j++) live.feed(audio(SILENCE))
			await vi.advanceTimersByTimeAsync(0)
		}
		expect(heard).toEqual(['utterance 1', 'utterance 2'])
		expect(log).toHaveBeenCalled()
	})

	it('says nothing after it is closed', async () => {
		const { live, feed, events, settle } = session(async () => 'late')
		feed(SPEECH, 5)
		feed(SILENCE, 7)
		live.close()
		await settle()
		expect(events).toEqual(['start'])
	})

	it('compacts long pre-speech silence without dropping pre-roll audio', async () => {
		const { feed, sent, events, settle } = session(async () => 'after long silence')
		// >64 silent chunks exercises head-indexed ring compaction before speech begins.
		feed(SILENCE, 90)
		feed(SPEECH, 5)
		feed(SILENCE, 7)
		await settle()
		expect(events).toEqual(['start', 'after long silence'])
		expect(sent).toHaveLength(1)
		const seconds = (sent[0]!.byteLength - 44) / 32_000
		expect(seconds).toBeGreaterThan(1.4)
		expect(seconds).toBeLessThan(2.0)
	})
})

describe('own-key speech', () => {
	const recorded = (respond: () => Response) => {
		const requests: Request[] = []
		const send: typeof fetch = async (input, init) => {
			requests.push(new Request(input, init))
			return respond()
		}
		return { requests, send }
	}

	it('speaks through OpenAI, or the compatible base URL saved with a custom key', async () => {
		for (const [modelId, baseUrl, url] of [
			['openai/tts-1', undefined, 'https://api.openai.com/v1/audio/speech'],
			['groq/playai-tts', 'https://groq.test/v1', 'https://groq.test/v1/audio/speech'],
		] as const) {
			const { requests, send } = recorded(() => new Response(new Uint8Array([1, 2, 3])))
			const tts = new ByokTTS({
				modelId,
				speaker: 'nova',
				leg: leg(modelId.split('/')[0]!, baseUrl),
				fetch: send,
			})
			expect(new Uint8Array((await tts.synthesize('hi'))!)).toEqual(new Uint8Array([1, 2, 3]))
			expect(requests[0]!.url).toBe(url)
			expect(requests[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`)
			expect(await requests[0]!.json()).toMatchObject({
				model: modelId.split('/')[1],
				voice: 'nova',
				input: 'hi',
			})
		}
	})

	it('speaks through Gemini as WAV', async () => {
		const { requests, send } = recorded(() =>
			Response.json({
				candidates: [
					{
						content: {
							parts: [
								{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: btoa('abcd') } },
							],
						},
						finishReason: 'STOP',
					},
				],
			}),
		)
		const tts = new ByokTTS({
			modelId: 'google/gemini-3.8-flash-tts',
			speaker: 'Kore',
			leg: leg('google'),
			fetch: send,
		})
		const wav = new Uint8Array((await tts.synthesize('hi'))!)
		expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF')
		expect(requests[0]!.headers.get('x-goog-api-key')).toBe(KEY)
	})

	it('reports a refusal by status alone', async () => {
		const { send } = recorded(() =>
			Response.json({ error: { message: `Incorrect API key: ${KEY}` } }, { status: 401 }),
		)
		const tts = new ByokTTS({
			modelId: 'openai/tts-1',
			speaker: 'nova',
			leg: leg('openai'),
			fetch: send,
		})
		const error = await tts.synthesize('hi').catch((e: unknown) => e)
		expect(error).toMatchObject({
			message: 'Text-to-speech with openai/tts-1 failed (HTTP 401)',
		})
		expect((error as Error).cause).toBeUndefined()
	})

	it('speaks through MiniMax t2a_v2 and decodes hex audio', async () => {
		for (const [baseUrl, expectedUrl] of [
			[undefined, 'https://api.minimax.io/v1/t2a_v2'],
			['https://api-us.minimax.io/v1/', 'https://api-us.minimax.io/v1/t2a_v2'],
		] as const) {
			const { requests, send } = recorded(() =>
				Response.json({
					data: { audio: '49443303' },
					base_resp: { status_code: 0, status_msg: 'success' },
				}),
			)
			const tts = new ByokTTS({
				modelId: 'minimax/speech-2.8-hd',
				speaker: 'English_expressive_narrator',
				leg: leg('minimax', baseUrl),
				fetch: send,
			})
			expect(new Uint8Array((await tts.synthesize('hello'))!)).toEqual(
				new Uint8Array([0x49, 0x44, 0x33, 0x03]),
			)
			expect(requests[0]!.url).toBe(expectedUrl)
			expect(requests[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`)
			expect(await requests[0]!.json()).toMatchObject({
				model: 'speech-2.8-hd',
				text: 'hello',
				stream: false,
				output_format: 'hex',
				voice_setting: { voice_id: 'English_expressive_narrator' },
				audio_setting: { format: 'mp3' },
			})
		}
	})

	it('maps MiniMax t2a_v2 auth and API errors without leaking the key', async () => {
		const authErr = new ByokTTS({
			modelId: 'minimax/speech-2.8-hd',
			speaker: 'English_CalmWoman',
			leg: leg('minimax'),
			fetch: recorded(() =>
				Response.json({ base_resp: { status_code: 1004, status_msg: `bad key ${KEY}` } }),
			).send,
		})
		const e1 = await authErr.synthesize('hi').catch((e: unknown) => e)
		expect(e1).toMatchObject({
			message: 'Text-to-speech with minimax/speech-2.8-hd failed (HTTP 401)',
		})
		expect(JSON.stringify(e1)).not.toContain(KEY)

		const apiErr = new ByokTTS({
			modelId: 'minimax/speech-2.8-hd',
			speaker: 'English_CalmWoman',
			leg: leg('minimax'),
			fetch: recorded(() =>
				Response.json({ base_resp: { status_code: 2022, status_msg: 'model error' } }),
			).send,
		})
		const e2 = await apiErr.synthesize('hi').catch((e: unknown) => e)
		expect(e2).toMatchObject({
			message: 'Text-to-speech with minimax/speech-2.8-hd failed',
		})
	})

	it('decodes mixed-case MiniMax hex audio and rejects malformed hex payloads', async () => {
		const mixed = new ByokTTS({
			modelId: 'minimax/speech-2.8-hd',
			speaker: 'English_CalmWoman',
			leg: leg('minimax'),
			fetch: recorded(() =>
				Response.json({
					data: { audio: 'DeAdBeEf09' },
					base_resp: { status_code: 0, status_msg: 'success' },
				}),
			).send,
		})
		expect(new Uint8Array((await mixed.synthesize('hi'))!)).toEqual(
			new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x09]),
		)

		for (const badHex of ['abc', '49zz', '49\u00e90']) {
			const bad = new ByokTTS({
				modelId: 'minimax/speech-2.8-hd',
				speaker: 'English_CalmWoman',
				leg: leg('minimax'),
				fetch: recorded(() =>
					Response.json({
						data: { audio: badHex },
						base_resp: { status_code: 0, status_msg: 'success' },
					}),
				).send,
			})
			await expect(bad.synthesize('hi')).rejects.toMatchObject({
				message: 'Text-to-speech with minimax/speech-2.8-hd failed',
			})
		}
	})

	it('refuses a provider with no speech API', () => {
		expect(() => byokTranscription({ modelId: 'minimax/x', leg: leg('minimax') })).toThrow(
			'cannot be used for speech-to-text',
		)
	})
})
