// Voice calls over a real socket: Gemini Live speech-to-text on the org's own Google key (the test Worker plays
// Google's server), and what each call is charged. Every test has its own org, so keys and voice flags stay in it.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb, revokeOrgProviderKey } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit'
import { getAgentByName } from 'agents'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
	chargesOf,
	connect,
	definition,
	publish,
	seedAgent,
	seedBillingOrg,
	seedOrg,
} from './helpers'
import { FAIL_WORD, SENTENCES_WORD, SLOW_WORD, STUB_REPLY, TOOL_CALL_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const KEK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const API_KEY = 'AIza-voice-secret-key'
const REPLY = STUB_REPLY.join('')
const FLUX = '@cf/deepgram/flux'
const NOVA = '@cf/deepgram/nova-3'
/** Synthesizes like the default TTS model, at another price. */
const PRICEY_TTS = '@cf/test/aura-pricey'

beforeAll(async () => {
	await seedOrg()
	const models = [
		{ id: PRICEY_TTS, kind: 'tts', price: { 'per 1k characters': 90_000 } },
		{ id: NOVA, kind: 'stt', price: { 'per audio minute (websocket)': 600_000 } },
	]
	await env.DB.batch(
		models.map(({ id, kind, price }) =>
			env.DB.prepare(
				`insert or ignore into model_catalog (id, kind, source, label, price, fetched_at)
				values (?, ?, 'workers-ai', ?, ?, ?)`,
			).bind(id, kind, id, JSON.stringify(price), Date.now()),
		),
	)
})

afterEach(() => vi.restoreAllMocks())

const voice = (overrides: Record<string, unknown> = {}) =>
	definition({ voice: { enabled: true, stt: { model: GEMINI_LIVE_STT_MODEL_ID }, ...overrides } })

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

/** An agent in a new org that allows voice. */
async function seedVoiceAgent(def: unknown = voice()) {
	const orgId = await seedBillingOrg({ balance: 1_000_000_000 })
	await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
		.bind(orgId)
		.run()
	const agentId = await seedAgent(def, 'active', orgId)
	return { orgId, agentId, stub: await agent(agentId) }
}

const addKey = (orgId: string, baseUrl?: string) =>
	addOrgProviderKey(createDb(env.DB), {
		organizationId: orgId,
		provider: 'google',
		plaintext: API_KEY,
		kek: KEK,
		baseUrl,
	})

/** A socket that asks for a call, with waits on the frames it gets back. */
async function startCall(agentId: string) {
	const { ws, frames } = await connect(agentId)
	const count = (type: string, status?: string) =>
		frames.filter((f) => f.type === type && (status === undefined || f.status === status)).length
	const seen = (type: string, options: { status?: string; times?: number } = {}) =>
		vi.waitFor(
			() => expect(count(type, options.status)).toBeGreaterThanOrEqual(options.times ?? 1),
			{ timeout: 15_000 },
		)
	const send = (type: string, rest: Record<string, unknown> = {}) =>
		ws.send(JSON.stringify({ type, ...rest }))
	send('start_call', { preferred_format: 'pcm16' })
	return { ws, frames, count, seen, send }
}

/** What Google sends for one finished utterance. */
const utterance = (text: string) => [
	{ interimInputTranscription: { text: text.slice(0, 4) } },
	{ inputTranscription: { text } },
	{ turnComplete: true },
]

/** The agent's call charges, once there are `count` of them. */
async function callCharges(agentId: string, count = 1) {
	const read = async () => (await chargesOf(agentId)).filter((c) => c.meter === 'voice_sec')
	await vi.waitFor(async () => expect((await read()).length).toBeGreaterThanOrEqual(count), {
		timeout: 5000,
	})
	return (await read()).map(({ model, baseMicroUsd, qty }) => ({
		model,
		baseMicroUsd,
		qty: JSON.parse(qty!) as { seconds: number; ttsChars: number },
	}))
}

/** Everything logged through `console` from now on, as text; errors keep their message and stack. */
function captureConsole() {
	const lines: string[] = []
	const text = (value: unknown): string =>
		value instanceof Error
			? `${value.stack} ${value.message} ${text(value.cause)}`
			: value && typeof value === 'object'
				? Object.entries(value)
						.map(([k, v]) => `${k}: ${text(v)}`)
						.join(' ')
				: String(value)
	for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
		vi.spyOn(console, method).mockImplementation((...args) => {
			lines.push(args.map(text).join(' '))
		})
	return { text: () => lines.join('\n') }
}

/** Binary (audio) frames on a socket, in arrival order. */
function audioFrames(ws: WebSocket) {
	const frames: ArrayBuffer[] = []
	ws.addEventListener('message', (event) => {
		if (typeof event.data !== 'string') frames.push(event.data as ArrayBuffer)
	})
	return frames
}

describe('Gemini Live calls', () => {
	it("transcribes on the org's Google key, answers aloud, and charges only the speech", async () => {
		const logs = captureConsole()
		const { orgId, agentId, stub } = await seedVoiceAgent(voice({ keyterms: ['Hare'] }))
		await addKey(orgId)
		const { ws, frames, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })

		const [opened] = await stub.geminiConnectionsForTest()
		expect(new URL(opened!.url).searchParams.get('key')).toBe(API_KEY)
		expect(JSON.parse(opened!.received[0]!)).toMatchObject({
			setup: {
				model: 'models/gemini-transcribe-live-1',
				inputAudioTranscription: { customVocabulary: ['Hare'] },
			},
		})

		ws.send(new Uint8Array(3200).fill(7).buffer)
		await vi.waitFor(async () => {
			const [upstream] = await stub.geminiConnectionsForTest()
			const audio = upstream!.received.flatMap(
				(f) => JSON.parse(f).realtimeInput?.audio?.data ?? [],
			)
			expect(audio.map(atob).join('')).toBe('\x07'.repeat(3200))
		})
		await stub.geminiSendForTest(0, utterance('hello there'))
		await seen('turn_metrics')
		expect(frames).toContainEqual({ type: 'transcript', role: 'user', text: 'hello there' })
		expect(frames).toContainEqual({ type: 'transcript_end', text: REPLY })

		send('end_call')
		const charges = await callCharges(agentId)
		// 15 000 µ$ per 1k characters of the default TTS model; the seconds are Google's to bill.
		expect(charges).toEqual([
			{
				model: GEMINI_LIVE_STT_MODEL_ID,
				baseMicroUsd: REPLY.length * 15,
				qty: { seconds: expect.any(Number), ttsChars: REPLY.length },
			},
		])
		await vi.waitFor(async () =>
			expect((await stub.geminiConnectionsForTest()).map((c) => c.closed)).toEqual([true]),
		)
		ws.close()
		expect(logs.text()).not.toContain('No catalog price')
		expect(logs.text()).not.toContain(API_KEY)
		expect(JSON.stringify(frames)).not.toContain(API_KEY)
	})

	it('stops the reply when the caller talks over it, and answers what they said', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, frames, count, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await stub.geminiSendForTest(0, utterance(`tell me ${SLOW_WORD}`))
		await seen('transcript_delta')
		expect(count('playback_interrupt')).toBe(0)

		await stub.geminiSendForTest(0, utterance('never mind'))
		await seen('playback_interrupt')
		await vi.waitFor(() => expect(frames).toContainEqual({ type: 'transcript_end', text: REPLY }), {
			timeout: 10_000,
		})
		expect(frames).toContainEqual({ type: 'transcript', role: 'user', text: 'never mind' })
		ws.close()
	})

	it('runs a delegated task in the background, and says its result when it lands', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent({
			...voice(),
			subAgents: { workers: [{ name: 'scout', description: 'Looks things up' }] },
		})
		await addKey(orgId)
		const { ws, frames, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		const task = JSON.stringify({ worker: 'scout', tasks: [`answer ${SLOW_WORD}`] })
		await stub.geminiSendForTest(0, utterance(`${TOOL_CALL_PREFIX}delegate:${task}`))

		// One reply to what was said, while the task is still running, and one with its result.
		await seen('transcript_end', { times: 2 })
		const replies = frames.filter((f) => f.type === 'transcript_end').map((f) => String(f.text))
		expect(replies[0]).toContain('running')
		ws.close()
	})

	it.each([{ mode: 'sentence' as const }, { mode: 'reply' as const }])(
		'speaks a $mode reply: first audio before the model finishes, or only after',
		async ({ mode }) => {
			const { orgId, agentId, stub } = await seedVoiceAgent(voice({ replySpeech: mode }))
			await addKey(orgId)
			const { ws, frames, seen } = await startCall(agentId)
			await seen('status', { status: 'listening' })
			const audio = audioFrames(ws)
			const started = Date.now()
			await stub.geminiSendForTest(0, utterance(SENTENCES_WORD))
			await vi.waitFor(() => expect(audio.length).toBeGreaterThan(0), { timeout: 15_000 })
			const firstAudioMs = Date.now() - started
			console.warn(`voice.replySpeech=${mode}: first audio after ${firstAudioMs} ms`)
			// Sentence mode speaks the first sentence while the model is still writing; reply mode
			// synthesizes only once the whole reply is written, so its transcript is already sent.
			expect(frames.some((f) => f.type === 'transcript_end')).toBe(mode === 'reply')
			ws.close()
		},
	)

	it('sends no more audio from a reply the caller talks over', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, frames, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		const audio = audioFrames(ws)
		await stub.geminiSendForTest(0, utterance(SENTENCES_WORD))
		await vi.waitFor(() => expect(audio.length).toBeGreaterThan(0), { timeout: 15_000 })
		// Counted as the frame lands: the new reply's audio can follow before a poll would notice it.
		let atInterrupt = -1
		ws.addEventListener('message', (event) => {
			if (typeof event.data === 'string' && event.data.includes('"playback_interrupt"'))
				atInterrupt = audio.length
		})
		await stub.geminiSendForTest(0, utterance('never mind'))
		await seen('playback_interrupt')
		await vi.waitFor(
			() => expect(frames.filter((f) => f.type === 'transcript_end')).toHaveLength(2),
			{ timeout: 15_000 },
		)
		// The old reply is cut off: only the new reply's single sentence follows the interrupt, though the old
		// one would still have been writing.
		await vi.waitFor(() => expect(audio.length).toBe(atInterrupt + 1))
		await new Promise((resolve) => setTimeout(resolve, 2_500))
		expect(audio.length).toBe(atInterrupt + 1)
		ws.close()
	})

	it('says a finished task without cutting off the reply being heard', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent({
			...voice(),
			subAgents: { workers: [{ name: 'scout', description: 'Looks things up' }] },
		})
		await addKey(orgId)
		const { ws, frames, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		const audio = audioFrames(ws)
		const task = JSON.stringify({ worker: 'scout', tasks: [`answer ${SLOW_WORD}`] })
		await stub.geminiSendForTest(0, utterance(`${TOOL_CALL_PREFIX}delegate:${task}`))
		await seen('transcript_end')
		await vi.waitFor(() => expect(audio.length).toBeGreaterThan(0), { timeout: 15_000 })
		const before = audio.length
		// How much audio had arrived when each reply or announcement was fully written.
		const heardAt: number[] = []
		ws.addEventListener('message', (event) => {
			if (typeof event.data === 'string' && event.data.includes('"transcript_end"'))
				heardAt.push(audio.length)
		})
		// The task finishes while the five-sentence reply is still being spoken.
		await stub.geminiSendForTest(0, utterance(SENTENCES_WORD))
		await vi.waitFor(() => expect(heardAt).toHaveLength(2), { timeout: 20_000 })
		// The announcement starts only after all five sentences were sent, and then is spoken itself.
		expect(heardAt[1]).toBe(before + 5)
		await vi.waitFor(() => expect(audio.length).toBe(before + 6), { timeout: 15_000 })
		expect(frames.filter((f) => f.type === 'transcript_end')).toHaveLength(3)
		ws.close()
	})

	it.each([
		{ state: 'missing', reason: /No Google API key is set/, prepare: async () => {} },
		{
			state: 'revoked',
			reason: /Google API key .* was revoked/,
			prepare: async (orgId: string) => {
				await addKey(orgId)
				await revokeOrgProviderKey(createDb(env.DB), { organizationId: orgId, provider: 'google' })
			},
		},
		{
			state: 'undecryptable',
			reason: /Google API key .* was rejected/,
			prepare: async (orgId: string) => {
				await addKey(orgId)
				await env.DB.prepare(
					'update org_provider_keys set ciphertext = ? where organization_id = ?',
				)
					.bind('not-a-valid-ciphertext', orgId)
					.run()
			},
		},
	])('refuses the call when the key is $state', async ({ reason, prepare }) => {
		const logs = captureConsole()
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await prepare(orgId)
		const { ws, frames, count, seen } = await startCall(agentId)
		await seen('error')
		// The second idle status ends the refused call; the first greeted the socket.
		await seen('status', { status: 'idle', times: 2 })
		expect(frames.find((f) => f.type === 'error')).toEqual({
			type: 'error',
			message: 'Voice call failed to start',
		})
		expect(count('status', 'listening')).toBe(0)
		expect(await stub.geminiConnectionsForTest()).toEqual([])
		expect(await stub.aiModelsForTest()).toEqual([])
		expect(await chargesOf(agentId)).toEqual([])
		expect(logs.text()).toMatch(reason)
		expect(logs.text()).not.toContain(API_KEY)
		ws.close()
	})

	it("refuses the call when the key's base URL would send it in clear", async () => {
		const logs = captureConsole()
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId, 'http://google-proxy.test')
		const { ws, frames, count, seen } = await startCall(agentId)
		await seen('error')
		expect(count('status', 'listening')).toBe(0)
		expect(await stub.geminiConnectionsForTest()).toEqual([])
		expect(logs.text() + JSON.stringify(frames)).not.toContain(API_KEY)
		ws.close()
	})

	it('ends the call and charges it once when Google goes away for good', async () => {
		const logs = captureConsole()
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, frames, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await stub.geminiSendForTest(0, utterance('hello there'))
		await seen('turn_metrics')

		await stub.geminiGoDownForTest()
		// A session may find out only when it next has audio to send.
		ws.send(new Uint8Array(3200).buffer)
		await seen('error')
		await seen('status', { status: 'idle', times: 2 })
		expect(frames.find((f) => f.type === 'error')).toMatchObject({ code: 'stt_connection_lost' })
		// Hanging up a call that already ended must not charge it again.
		send('end_call')
		await seen('status', { status: 'idle', times: 3 })
		expect(await callCharges(agentId)).toMatchObject([{ qty: { ttsChars: REPLY.length } }])
		ws.close()
		expect(logs.text()).not.toContain(API_KEY)
	})

	it('starts nothing for a call hung up while its key is read, and a new call on the socket works', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, seen, send } = await startCall(agentId)
		send('end_call')
		await seen('status', { status: 'idle', times: 2 })
		send('start_call')
		await seen('status', { status: 'listening' })
		send('end_call')
		expect(await callCharges(agentId)).toHaveLength(1)
		expect(await stub.geminiConnectionsForTest()).toHaveLength(1)
		ws.close()
	})

	it('ends the call when the agent stops being available just as it starts', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		// Suspended after the call was allowed, before it was recorded.
		await runInDurableObject(stub as unknown as DurableObjectStub<TestHareChat>, (chat) => {
			const allow = chat.beforeCallStart.bind(chat)
			chat.beforeCallStart = async (connection) => {
				const allowed = await allow(connection)
				await env.DB.prepare("update agents set status = 'suspended' where id = ?")
					.bind(agentId)
					.run()
				return allowed
			}
		})
		const { ws, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		// Left open, it would go on transcribing with no meter and no idle timer.
		await vi.waitFor(async () =>
			expect((await stub.geminiConnectionsForTest()).map((c) => c.closed)).toEqual([true]),
		)
		ws.close()
	})

	it('closes the Google connection and charges once when the caller drops', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await stub.geminiSendForTest(0, utterance('hello there'))
		await seen('turn_metrics')
		ws.close()
		await vi.waitFor(async () =>
			expect((await stub.geminiConnectionsForTest()).map((c) => c.closed)).toEqual([true]),
		)
		expect(await callCharges(agentId)).toMatchObject([
			{ baseMicroUsd: REPLY.length * 15, qty: { ttsChars: REPLY.length } },
		])
	})
})

describe('Own-key speech calls', () => {
	const own = voice({
		stt: { model: 'openai/whisper-1' },
		tts: { model: 'openai/tts-1', speaker: 'nova' },
	})
	const addOpenAiKey = (orgId: string) =>
		addOrgProviderKey(createDb(env.DB), {
			organizationId: orgId,
			provider: 'openai',
			plaintext: API_KEY,
			kek: KEK,
		})
	const speak = (ws: WebSocket) => {
		ws.send(new Int16Array(8000).fill(6000).buffer)
		ws.send(new Int16Array(16_000).buffer)
	}

	it('hears and answers on the org key, and records the call without charging it', async () => {
		const logs = captureConsole()
		const { orgId, agentId, stub } = await seedVoiceAgent(own)
		await addOpenAiKey(orgId)
		const { ws, frames, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		speak(ws)
		await seen('turn_metrics')
		const requests = await stub.speechRequestsForTest()
		expect(new Set(requests.map((r) => new URL(r.url).pathname))).toEqual(
			new Set(['/v1/audio/transcriptions', '/v1/audio/speech']),
		)
		expect(requests.every((r) => r.authorization === `Bearer ${API_KEY}`)).toBe(true)
		send('end_call')
		expect(await callCharges(agentId)).toEqual([
			{
				model: 'openai/whisper-1',
				baseMicroUsd: 0,
				qty: { seconds: expect.any(Number), ttsChars: REPLY.length },
			},
		])
		ws.close()
		expect(logs.text()).not.toContain('No catalog price')
		expect(logs.text() + JSON.stringify(frames)).not.toContain(API_KEY)
	})

	it('refuses the call when only the text-to-speech key is missing', async () => {
		const logs = captureConsole()
		const { agentId } = await seedVoiceAgent(
			voice({ stt: { model: FLUX }, tts: { model: 'openai/tts-1', speaker: 'nova' } }),
		)
		const { ws, count, seen } = await startCall(agentId)
		await seen('error')
		expect(count('status', 'listening')).toBe(0)
		expect(logs.text()).toMatch(/No OpenAI API key is set/)
		ws.close()
	})

	it('ends the call when the provider refuses the key, without repeating its answer', async () => {
		const logs = captureConsole()
		const { orgId, agentId, stub } = await seedVoiceAgent(own)
		await addOpenAiKey(orgId)
		const { ws, frames, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await stub.speechFailForTest(401)
		speak(ws)
		await seen('error')
		await seen('status', { status: 'idle', times: 2 })
		expect(logs.text() + JSON.stringify(frames)).not.toContain(API_KEY)
		ws.close()
	})
})

describe('Call charges', () => {
	it('prices each reply at the TTS model that spoke it and keeps the STT model the call began with', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await stub.geminiSendForTest(0, utterance('hello there'))
		await seen('turn_metrics')

		await publish(
			agentId,
			voice({ stt: { model: FLUX }, tts: { model: PRICEY_TTS, speaker: 'asteria' } }),
		)
		await stub.geminiSendForTest(0, utterance('and again'))
		await seen('turn_metrics', { times: 2 })
		send('end_call')
		expect(await callCharges(agentId)).toEqual([
			{
				model: GEMINI_LIVE_STT_MODEL_ID,
				baseMicroUsd: REPLY.length * 15 + REPLY.length * 90,
				qty: { seconds: expect.any(Number), ttsChars: REPLY.length * 2 },
			},
		])
		ws.close()
	})

	it('charges a Workers AI call its seconds at the price of the model it began with', async () => {
		const { agentId } = await seedVoiceAgent(voice({ stt: { model: FLUX } }))
		const { ws, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await publish(agentId, voice({ stt: { model: NOVA } }))
		// The spoken turn reads the new version.
		ws.send(new Uint8Array(3200).buffer)
		await seen('turn_metrics')
		send('end_call')
		const [charge] = await callCharges(agentId)
		expect(charge!.model).toBe(FLUX)
		expect(charge!.baseMicroUsd).toBe(
			Math.ceil((charge!.qty.seconds * 7_700) / 60 + REPLY.length * 15),
		)
		ws.close()
	})

	it('does not hang up on a caller who is waiting for an answer', async () => {
		const setTimer = vi.spyOn(globalThis, 'setTimeout')
		const idleCallbacks = () =>
			setTimer.mock.calls.flatMap(([run, ms]) => (ms === 120_000 ? [run as () => void] : []))
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const { ws, seen, count } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		await stub.geminiSendForTest(0, utterance(`tell me ${SLOW_WORD}`))
		await seen('status', { status: 'thinking' })
		// Two quiet minutes pass while the turn is still running.
		const idle = count('status')
		idleCallbacks().at(-1)!()
		expect(count('status')).toBe(idle)
		await seen('turn_metrics')
		ws.close()
	})

	it('charges two open calls separately and keeps the one in use alive', async () => {
		const setTimer = vi.spyOn(globalThis, 'setTimeout')
		const clearTimer = vi.spyOn(globalThis, 'clearTimeout')
		/** Idle timers in the order they were set. */
		const idleTimers = () =>
			setTimer.mock.calls.flatMap(([, ms], i) =>
				ms === 120_000 ? [setTimer.mock.results[i]!.value as unknown] : [],
			)
		const { orgId, agentId, stub } = await seedVoiceAgent()
		await addKey(orgId)
		const first = await startCall(agentId)
		await vi.waitFor(() => expect(idleTimers()).toHaveLength(1))
		const second = await startCall(agentId)
		await vi.waitFor(() => expect(idleTimers()).toHaveLength(2))
		const [firstIdle, secondIdle] = idleTimers()

		await stub.geminiSendForTest(0, utterance('hello there'))
		await first.seen('turn_metrics')
		const cleared = clearTimer.mock.calls.map(([timer]) => timer as unknown)
		expect(cleared).toContain(firstIdle)
		expect(cleared).not.toContain(secondIdle)
		expect(second.count('transcript')).toBe(0)

		first.send('end_call')
		expect(await callCharges(agentId)).toMatchObject([
			{ baseMicroUsd: REPLY.length * 15, qty: { ttsChars: REPLY.length } },
		])
		await vi.waitFor(async () =>
			expect((await stub.geminiConnectionsForTest()).map((c) => c.closed)).toEqual([true, false]),
		)
		second.send('end_call')
		expect((await callCharges(agentId, 2))[1]).toMatchObject({
			baseMicroUsd: 0,
			qty: { ttsChars: 0 },
		})
		first.ws.close()
		second.ws.close()
	})
})

describe('Full-duplex Live Agent calls (HareChat live & dual modes)', () => {
	it('sanitizes Gemini tool schemas and buffers early audio sent during async start_call', async () => {
		const def = definition({
			tools: { webSearch: true },
			voice: {
				enabled: true,
				mode: 'live',
				live: {
					model: 'google/gemini-live-1',
					speaker: 'Aoede',
				},
			},
		})
		const { orgId, agentId, stub } = await seedVoiceAgent(def)
		await addKey(orgId)

		const { ws, frames } = await connect(agentId)
		const seen = (type: string, status?: string) =>
			vi.waitFor(
				() =>
					expect(
						frames.some((f) => f.type === type && (status === undefined || f.status === status)),
					).toBe(true),
				{ timeout: 15_000 },
			)
		// Send start_call followed immediately by early audio before async setup finishes.
		ws.send(JSON.stringify({ type: 'start_call', preferred_format: 'pcm16' }))
		ws.send(JSON.stringify({ type: 'start_of_speech' }))
		ws.send(new Uint8Array(640).fill(9).buffer)

		await seen('audio_config')
		await seen('status', 'listening')
		expect(frames).toContainEqual({ type: 'audio_config', format: 'pcm16', sampleRate: 24_000 })

		const [opened] = await stub.liveConnectionsForTest()
		expect(opened).toBeDefined()
		const setupFrame = JSON.parse(opened!.received[0]!)
		expect(setupFrame.setup.model).toBe('models/gemini-live-1')
		expect(setupFrame.setup.realtimeInputConfig.activityHandling).toBe('NO_INTERRUPTION')
		expect(setupFrame.setup.tools?.[0]?.functionDeclarations?.length).toBeGreaterThan(0)
		const serializedTools = JSON.stringify(setupFrame.setup.tools)
		expect(serializedTools).not.toContain('$schema')
		expect(serializedTools).not.toContain('additionalProperties')
		expect((await stub.getSettings()).agent?.voiceInterruptOnSpeech).toBe(false)

		// Early audio chunk sent during async start_call must flush upstream once ready.
		await vi.waitFor(async () => {
			const [upstream] = await stub.liveConnectionsForTest()
			const audio = upstream!.received.flatMap(
				(f) => JSON.parse(f).realtimeInput?.audio?.data ?? [],
			)
			expect(audio.map(atob).join('')).toBe('\x09'.repeat(640))
		})

		ws.send(JSON.stringify({ type: 'end_call' }))
		await vi.waitFor(async () => {
			const [upstream] = await stub.liveConnectionsForTest()
			expect(upstream?.closed).toBe(true)
		})
		ws.close()
	})

	it('starts a live call knowing what the agent remembers and what was said', async () => {
		const { orgId, agentId, stub } = await seedVoiceAgent(
			definition({
				memory: { enabled: true },
				voice: {
					enabled: true,
					mode: 'live',
					live: { model: 'google/gemini-live-1' },
				},
			}),
		)
		await addKey(orgId)
		await runInDurableObject(stub, async (instance) => {
			await instance.setMemory('Sam likes tea.')
			await instance.addMessages([
				{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Book the blue room.' }] },
			])
		})
		const { ws, seen } = await startCall(agentId)
		await seen('status', { status: 'listening' })
		const [opened] = await stub.liveConnectionsForTest()
		const system = JSON.stringify(JSON.parse(opened!.received[0]!).setup.systemInstruction)
		expect(system).toContain('Sam likes tea.')
		expect(system).toContain('user: Book the blue room.')
		ws.close()
	})

	it('uses GA OpenAI Realtime protocol (no beta header) in dual mode and respects opt-in interruptOnSpeech', async () => {
		const def = definition({
			voice: {
				enabled: true,
				mode: 'dual',
				live: {
					model: 'openai/gpt-realtime',
					speaker: 'alloy',
					vad: { interruptOnSpeech: true },
				},
			},
		})
		const { orgId, agentId, stub } = await seedVoiceAgent(def)
		await addOrgProviderKey(createDb(env.DB), {
			organizationId: orgId,
			provider: 'openai',
			plaintext: 'sk-live-openai-secret',
			kek: KEK,
		})

		expect((await stub.getSettings()).agent?.voiceInterruptOnSpeech).toBe(true)

		const { ws, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })

		const [opened] = await stub.liveConnectionsForTest()
		expect(opened?.headers.authorization).toBe('Bearer sk-live-openai-secret')
		expect(opened?.headers['OpenAI-Beta']).toBeUndefined()
		const update = JSON.parse(opened!.received[0]!)
		expect(update.type).toBe('session.update')
		expect(update.session.type).toBe('realtime')
		expect(update.session.output_modalities).toEqual(['audio'])
		expect(update.session.audio.input.turn_detection.interrupt_response).toBe(true)
		expect(update.session.audio.output.voice).toBe('alloy')
		expect(update.session.tools.map((t: { name: string }) => t.name)).toEqual(['delegate_to_think'])

		send('end_call')
		await vi.waitFor(async () => {
			const [upstream] = await stub.liveConnectionsForTest()
			expect(upstream?.closed).toBe(true)
		})
		ws.close()
	})

	const SLOW_REPLY = 'word '.repeat(30).trim()

	/** A dual-mode Gemini call, and the task its live model hands to Think. */
	async function handOff(task: string, tools?: Record<string, unknown>) {
		const def = definition({
			...(tools && { tools }),
			voice: { enabled: true, mode: 'dual', live: { model: 'google/gemini-live-1' } },
		})
		const { orgId, agentId, stub } = await seedVoiceAgent(def)
		await addKey(orgId)
		await stub.setVoiceProgressForTest(100, 100)
		const call = await startCall(agentId)
		await call.seen('status', { status: 'listening' })
		await stub.liveSendForTest(0, {
			toolCall: { functionCalls: [{ id: 'fc-1', name: 'delegate_to_think', args: { task } }] },
		})
		const sent = async () =>
			(await stub.liveConnectionsForTest())[0]!.received.map(
				(f) =>
					JSON.parse(f) as {
						toolResponse?: { functionResponses: unknown[] }
						clientContent?: { turns: { parts: { text: string }[] }[] }
					},
			)
		const responses = async () =>
			(await sent()).flatMap((f) => f.toolResponse?.functionResponses ?? [])
		const notices = async () =>
			(await sent()).flatMap((f) => f.clientContent?.turns[0]?.parts[0]?.text ?? [])
		return { ...call, stub, responses, notices }
	}

	it('says a handed-off task is waiting for approval, not that it finished', async () => {
		const call = await handOff(`${TOOL_CALL_PREFIX}web_search:{"query":"hare"}`, {
			toolSearch: false,
			webSearch: true,
			approval: { webSearch: 'ask' },
		})
		const { ws, stub, responses, notices } = call
		await vi.waitFor(async () => expect(await responses()).toHaveLength(1))
		await stub.liveSendForTest(0, { serverContent: { turnComplete: true } })
		await vi.waitFor(
			async () => expect((await notices()).join()).toContain('has not been done yet'),
			{ timeout: 15_000 },
		)
		expect((await notices()).join()).not.toContain('finished without a written answer')
		ws.close()
	})

	it('keeps the call and get-messages answering while a handed-off page fetch hangs', async () => {
		const logs = captureConsole()
		const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}))
		const call = await handOff(`${TOOL_CALL_PREFIX}web_fetch:{"url":"https://example.com/slow"}`, {
			toolSearch: false,
			webFetch: true,
		})
		const { ws, stub, notices } = call
		await vi.waitFor(() => expect(fetched).toHaveBeenCalled(), { timeout: 15_000 })

		const startedAt = Date.now()
		const res = await stub.fetch('https://hare-agents.test/get-messages')
		expect(res.status).toBe(200)
		expect(Date.now() - startedAt).toBeLessThan(2_000)

		ws.send(new Uint8Array(640).fill(7).buffer)
		await vi.waitFor(async () => {
			const audio = (await stub.liveConnectionsForTest())[0]!.received.flatMap(
				(f) => JSON.parse(f).realtimeInput?.audio?.data ?? [],
			)
			expect(audio.map(atob).join('')).toContain('\x07'.repeat(640))
		})
		await stub.liveSendForTest(0, { serverContent: { turnComplete: true } })
		await vi.waitFor(
			async () => expect((await notices()).join()).toContain('the latest step is web fetch'),
			{ timeout: 15_000 },
		)
		expect(logs.text()).not.toContain('Voice call stalled')
		ws.close()
	})

	it('treats a call made again on the same socket as a new one', async () => {
		const logs = captureConsole()
		const { ws, stub, send, seen, responses } = await handOff(`tell me ${SLOW_WORD}`)
		await vi.waitFor(async () => expect(await responses()).toHaveLength(1))
		send('end_call')
		await seen('status', { status: 'idle' })
		send('start_call')
		await vi.waitFor(async () => expect(await stub.liveConnectionsForTest()).toHaveLength(2))
		await vi.waitFor(() => expect(logs.text()).toMatch(/Voice task finished .*callEnded: true/), {
			timeout: 15_000,
		})
		ws.close()
	})

	it('acknowledges a handed-off task at once, reports progress, then says the result', async () => {
		const logs = captureConsole()
		const { ws, stub, responses, notices } = await handOff(`tell me ${SLOW_WORD}`)

		await vi.waitFor(async () =>
			expect(await responses()).toMatchObject([{ id: 'fc-1', response: { status: 'started' } }]),
		)
		// The acknowledgement is spoken and the turn ends; the task is still running.
		expect((await notices()).some((n) => n.includes('has finished'))).toBe(false)
		await stub.liveSendForTest(0, { serverContent: { turnComplete: true } })
		await vi.waitFor(
			async () => expect((await notices()).join()).toContain('is still running after'),
			{ timeout: 15_000 },
		)
		await vi.waitFor(
			async () =>
				expect((await notices()).join()).toContain(`Tell the caller the result now: ${SLOW_REPLY}`),
			{ timeout: 15_000 },
		)
		expect(await responses()).toHaveLength(1)
		expect(logs.text()).toContain('Voice task started')
		expect(logs.text()).toMatch(/Voice task finished .*ms: \d+.*callEnded: false/)
		ws.close()
	})

	it('describes a handed-off task that failed without quoting its error', async () => {
		const logs = captureConsole()
		const { ws } = await handOff(`tell me ${FAIL_WORD}`)
		await vi.waitFor(() => expect(logs.text()).toMatch(/Voice task failed .*messageLength: \d+/), {
			timeout: 15_000,
		})
		expect(logs.text()).not.toContain('stub model failure')
		ws.close()
	})

	it('finishes a handed-off task into the thread when the caller hangs up first', async () => {
		const logs = captureConsole()
		const { ws, stub, send, responses } = await handOff(`tell me ${SLOW_WORD}`)
		await vi.waitFor(async () => expect(await responses()).toHaveLength(1))
		send('end_call')
		await vi.waitFor(async () =>
			expect((await stub.liveConnectionsForTest())[0]!.closed).toBe(true),
		)
		ws.close()

		await vi.waitFor(() => expect(logs.text()).toMatch(/Voice task finished .*callEnded: true/), {
			timeout: 15_000,
		})
		await runInDurableObject(stub, async (instance) => {
			const last = instance.messages.at(-1)!
			expect(last.role).toBe('assistant')
			expect(last.parts).toContainEqual(
				expect.objectContaining({ type: 'text', text: 'word '.repeat(30) }),
			)
		})
	})

	it('runs a GPT-Live call: its own protocol, and delegations answered by Think', async () => {
		const def = definition({
			voice: {
				enabled: true,
				mode: 'live',
				live: { model: 'openai/gpt-live-1.2', speaker: 'marin' },
			},
		})
		const { orgId, agentId, stub } = await seedVoiceAgent(def)
		await addOrgProviderKey(createDb(env.DB), {
			organizationId: orgId,
			provider: 'openai',
			plaintext: 'sk-live-openai-secret',
			kek: KEK,
		})

		const { ws, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })

		const upstream = async () => (await stub.liveConnectionsForTest())[0]!
		const sent = async (type: string) =>
			(await upstream()).received
				.map((f) => JSON.parse(f) as Record<string, unknown>)
				.filter((f) => f.type === type)
		const opened = await upstream()
		expect(opened.url).toBe('https://api.openai.com/v1/live/sessions')
		expect(opened.headers.authorization).toBe('Bearer sk-live-openai-secret')
		const [start] = (await sent('session.start')) as [
			{ session: { model: string; instructions: string; delegation: unknown; audio: unknown } },
		]
		expect(start.session.model).toBe('gpt-live-1.2')
		expect(start.session.delegation).toEqual({ type: 'client' })
		expect(start.session.audio).toEqual({
			format: { type: 'audio/pcm', rate: 24_000 },
			output: { voice: 'marin' },
		})
		expect(start.session.instructions).toContain('delegate to the backend')

		// The caller asks for something; GPT-Live hands it over without saying what it was.
		await stub.liveSendForTest(0, {
			type: 'session.input_transcript.delta',
			delta: 'echo: the blue room is booked',
			start_ms: 0,
			end_ms: 900,
		})
		await stub.liveSendForTest(0, {
			type: 'session.delegation.created',
			offset_ms: 900,
			delegation: { id: 'item_1', type: 'delegation', target: 'client' },
		})
		await vi.waitFor(
			async () =>
				expect(await sent('session.commentary.append')).toEqual([
					{
						type: 'session.commentary.append',
						delegation_id: 'item_1',
						content: 'the blue room is booked',
					},
				]),
			{ timeout: 15_000 },
		)

		send('end_call')
		await vi.waitFor(async () => expect((await upstream()).closed).toBe(true))
		expect(await sent('session.close')).toHaveLength(1)
		// Nothing of Realtime's was sent along the way.
		expect(await sent('session.update')).toEqual([])
		expect(await sent('input_audio_buffer.append')).toEqual([])
		ws.close()
	})

	it('connects Google Live via Cloudflare AI Gateway with gatewayToken and no provider apiKey', async () => {
		const gwBase =
			'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/hare/google-ai-studio'
		const def = definition({
			voice: {
				enabled: true,
				mode: 'live',
				live: {
					model: 'google/gemini-live-1',
					speaker: 'Aoede',
				},
			},
		})
		const { orgId, agentId, stub } = await seedVoiceAgent(def)
		await addOrgProviderKey(createDb(env.DB), {
			organizationId: orgId,
			provider: 'google',
			plaintext: null,
			gatewayToken: 'cf-aig-live-token',
			baseUrl: gwBase,
			kek: KEK,
		})

		const { ws, seen, send } = await startCall(agentId)
		await seen('status', { status: 'listening' })

		const [opened] = await stub.liveConnectionsForTest()
		expect(opened?.url).toBe(
			`${gwBase}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`,
		)
		expect(opened?.headers['cf-aig-authorization']).toBe('Bearer cf-aig-live-token')

		send('end_call')
		await vi.waitFor(async () => {
			const [upstream] = await stub.liveConnectionsForTest()
			expect(upstream?.closed).toBe(true)
		})
		ws.close()
	})
})
