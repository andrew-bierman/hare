import type { createDb, SpendGateDecision } from '@hare/data'
import { AgentDefinitionV1 } from '@hare/definition'
import { exactCost } from '@hare/kit'
import type { Connection } from 'agents'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ByokError, type ByokLeg } from '../src/byok'
import {
	evaluateAgentSpendGate,
	fetchTurnBilling,
	recordLedgerCharge,
	resolveByokResultsBatch,
} from '../src/hare-chat-billing'
import type { Loaded } from '../src/hare-chat-helpers'
import { HareVoiceController, type HareVoiceDeps } from '../src/hare-chat-voice'

const {
	catalogPricesMock,
	chargeMock,
	evaluateSpendGateMock,
	getOrgProviderKeyForRequestMock,
	getOrgProviderKeysForRequestMock,
	loadAgentTurnMock,
	markupBpsMock,
} = vi.hoisted(() => ({
	catalogPricesMock: vi.fn(),
	chargeMock: vi.fn(),
	evaluateSpendGateMock: vi.fn(),
	getOrgProviderKeyForRequestMock: vi.fn(),
	getOrgProviderKeysForRequestMock: vi.fn(),
	loadAgentTurnMock: vi.fn(),
	markupBpsMock: vi.fn(),
}))

vi.mock('@hare/data', () => ({
	catalogPrices: catalogPricesMock,
	charge: chargeMock,
	evaluateSpendGate: evaluateSpendGateMock,
	getOrgProviderKeyForRequest: getOrgProviderKeyForRequestMock,
	getOrgProviderKeysForRequest: getOrgProviderKeysForRequestMock,
	loadAgentTurn: loadAgentTurnMock,
	markupBps: markupBpsMock,
}))

type HareDb = ReturnType<typeof createDb>
const FAKE_DB = {} as HareDb

function makeLoaded(overrides?: {
	voiceEnabled?: boolean
	agentVoiceEnabled?: boolean
	voiceMode?: 'pipeline' | 'live' | 'dual'
	liveModel?: string
	sttModel?: string
	ttsModel?: string
	plainSpeech?: boolean
	minTranscriptChars?: number
}): Loaded {
	const def = AgentDefinitionV1.parse({
		name: 'Voice Tester',
		model: { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
		instructions: 'Be brief.',
		voice: {
			enabled: overrides?.agentVoiceEnabled ?? true,
			mode: overrides?.voiceMode ?? 'pipeline',
			plainSpeech: overrides?.plainSpeech ?? true,
			minTranscriptChars: overrides?.minTranscriptChars ?? 3,
			stt: { model: overrides?.sttModel ?? '@cf/deepgram/flux' },
			tts: {
				model: overrides?.ttsModel ?? '@cf/deepgram/aura-2-en',
				speaker: overrides?.ttsModel ? 'nova' : 'luna',
			},
			...(overrides?.liveModel && { live: { model: overrides.liveModel } }),
		},
	})
	return {
		row: {
			agentId: 'agent_1',
			organizationId: 'org_1',
			versionId: 'ver_1',
			versionNumber: 1,
			definition: JSON.stringify(def),
			blocked: null,
			voiceEnabled: overrides?.voiceEnabled ?? true,
		},
		def,
		efforts: {},
		contextWindows: {},
	}
}

function makeConnection(id = 'conn_1') {
	const sent: string[] = []
	const connection = {
		id,
		send: vi.fn((payload: string) => {
			sent.push(payload)
		}),
	} as unknown as Connection
	return { connection, sent }
}

function makeVoiceDeps(overrides: Partial<HareVoiceDeps> = {}) {
	let loaded: Loaded | undefined = makeLoaded()
	const forceEndCall = vi.fn()
	const onAllCallsEnded = vi.fn()
	const billingFor = vi.fn((_loaded: Loaded, _models: string[]) =>
		Promise.resolve({
			markupBps: 0,
			prices: new Map<string, Record<string, number>>([
				['@cf/deepgram/flux', { 'per minute': 6_000 }],
				['@cf/deepgram/aura-2-en', { 'per 1k chars': 1_000 }],
			]),
		}),
	)
	const charge = vi.fn(() => Promise.resolve(0))
	const deps: HareVoiceDeps = {
		getLoaded: () => loaded,
		load: vi.fn(() => {
			if (!loaded) return Promise.reject(new Error('not loaded'))
			return Promise.resolve(loaded)
		}),
		isSubAgent: () => false,
		gate: vi.fn(() => Promise.resolve({ action: 'allow', downgraded: false } as SpendGateDecision)),
		byokLeg: vi.fn(() => Promise.resolve({ kind: 'credits' } as ByokLeg)),
		billingFor,
		charge,
		getAIBinding: () => ({}) as Ai,
		speechFetch: () => undefined,
		geminiLiveConnect: () => undefined,
		liveSocketConnect: () => undefined,
		getTools: () => ({}),
		forceEndCall,
		addMessages: vi.fn(() => Promise.resolve()),
		runVoiceTurn: vi.fn(() => Promise.resolve()),
		onAllCallsEnded,
		...overrides,
	}
	return {
		deps,
		setLoaded: (next: Loaded | undefined) => {
			loaded = next
		},
		forceEndCall,
		onAllCallsEnded,
		billingFor,
		charge,
	}
}

describe('hare-chat-billing', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('skips catalogPrices when models is empty and fetches both in parallel otherwise', async () => {
		markupBpsMock.mockResolvedValue(1_500)
		const emptyResult = await fetchTurnBilling(FAKE_DB, 'org_1', [])
		expect(emptyResult.markupBps).toBe(1_500)
		expect(emptyResult.prices.size).toBe(0)
		expect(catalogPricesMock).not.toHaveBeenCalled()

		const prices = new Map([['@cf/meta/llama-3.3-70b-instruct-fp8-fast', { input: 10 }]])
		catalogPricesMock.mockResolvedValue(prices)
		const loadedResult = await fetchTurnBilling(FAKE_DB, 'org_1', [
			'@cf/meta/llama-3.3-70b-instruct-fp8-fast',
		])
		expect(loadedResult).toEqual({ markupBps: 1_500, prices })
		expect(catalogPricesMock).toHaveBeenCalledWith(FAKE_DB, [
			'@cf/meta/llama-3.3-70b-instruct-fp8-fast',
		])
	})

	it('deduplicates providers and captures fail-closed ByokError per model in resolveByokResultsBatch', async () => {
		const cache = new Map<string, ByokLeg>()
		const creditsOnly = await resolveByokResultsBatch({
			db: FAKE_DB,
			orgId: 'org_1',
			modelIds: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
			kek: 'kek',
			cache,
		})
		expect(getOrgProviderKeysForRequestMock).not.toHaveBeenCalled()
		expect(creditsOnly.get('@cf/meta/llama-3.3-70b-instruct-fp8-fast')).toEqual({
			ok: true,
			leg: { kind: 'credits' },
		})
		expect(cache.get('@cf/meta/llama-3.3-70b-instruct-fp8-fast')).toEqual({ kind: 'credits' })

		getOrgProviderKeysForRequestMock.mockResolvedValue(
			new Map([
				['openai', { status: 'revoked' }],
				['anthropic', { status: 'missing' }],
			]),
		)
		const mixed = await resolveByokResultsBatch({
			db: FAKE_DB,
			orgId: 'org_1',
			modelIds: ['openai/gpt-5', 'openai/gpt-5-mini', 'anthropic/claude-sonnet-4-6'],
			kek: 'kek',
			cache,
		})
		expect(getOrgProviderKeysForRequestMock).toHaveBeenCalledTimes(1)
		expect(getOrgProviderKeysForRequestMock).toHaveBeenCalledWith(FAKE_DB, {
			organizationId: 'org_1',
			providers: ['openai', 'anthropic'],
			kek: 'kek',
		})
		const openaiFirst = mixed.get('openai/gpt-5')
		expect(openaiFirst?.ok).toBe(false)
		if (openaiFirst && !openaiFirst.ok) {
			expect(openaiFirst.error).toBeInstanceOf(ByokError)
		}
		expect(mixed.get('anthropic/claude-sonnet-4-6')).toEqual({
			ok: true,
			leg: { kind: 'credits' },
		})
	})

	it('evaluates sub-agent parent spend gates and refuses suspended or cross-org parents', async () => {
		const loaded = makeLoaded()
		evaluateSpendGateMock.mockResolvedValue({ action: 'allow', downgraded: false })
		const topLevel = await evaluateAgentSpendGate({
			db: FAKE_DB,
			loaded,
			origin: 'user',
			hareMode: 'production',
			subAgent: undefined,
		})
		expect(topLevel).toEqual({ action: 'allow', downgraded: false })
		expect(loadAgentTurnMock).not.toHaveBeenCalled()

		loadAgentTurnMock.mockResolvedValue({
			agentId: 'parent_1',
			organizationId: 'other_org',
			versionId: 'v1',
			blocked: null,
			definition: loaded.row.definition,
		})
		const crossOrg = await evaluateAgentSpendGate({
			db: FAKE_DB,
			loaded,
			origin: 'user',
			hareMode: 'production',
			subAgent: {
				subAgentId: 'agent_1',
				parentAgentId: 'parent_1',
				userId: 'user_1',
				orgId: 'org_1',
			},
		})
		expect(crossOrg).toEqual({
			action: 'refuse',
			refusal: {
				code: 'agent_suspended',
				message: 'Sub-agent belongs to a different organization.',
			},
		})

		loadAgentTurnMock.mockResolvedValue({
			agentId: 'parent_1',
			organizationId: 'org_1',
			versionId: 'v1',
			blocked: null,
			definition: loaded.row.definition,
		})
		evaluateSpendGateMock
			.mockResolvedValueOnce({ action: 'allow', downgraded: false })
			.mockResolvedValueOnce({ action: 'allow', downgraded: true })
		const combined = await evaluateAgentSpendGate({
			db: FAKE_DB,
			loaded,
			origin: 'user',
			hareMode: 'production',
			subAgent: {
				subAgentId: 'agent_1',
				parentAgentId: 'parent_1',
				userId: 'user_1',
				orgId: 'org_1',
			},
		})
		expect(combined).toEqual({ action: 'allow', downgraded: true })
	})

	it('records child refs, skips turn cost on replay, and zeroes BYOK charges', async () => {
		const loaded = makeLoaded()
		const onTurnCost = vi.fn()
		chargeMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

		const cost = exactCost([{ qty: 100, price: 10, per: 1 }])
		const charged = await recordLedgerCharge({
			db: FAKE_DB,
			loaded,
			identity: { userId: 'user_1', parentAgentId: 'parent_1' },
			input: {
				meter: 'tokens',
				ref: 'turn:t1:tokens',
				cost,
				billing: { markupBps: 1_000 },
				turn: 't1',
				model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
			},
			onTurnCost,
		})
		expect(charged).toBe(1_100)
		expect(onTurnCost).toHaveBeenCalledWith('t1', 1_100)
		expect(chargeMock).toHaveBeenCalledWith(
			FAKE_DB,
			expect.objectContaining({
				parentAgentId: 'parent_1',
				ref: 'org_1:sub:agent_1:turn:t1:tokens',
				chargeMicroUsd: 1_100,
				baseMicroUsd: 1_000,
			}),
		)

		const replayed = await recordLedgerCharge({
			db: FAKE_DB,
			loaded,
			identity: { userId: 'user_1' },
			input: {
				meter: 'tokens',
				ref: 'turn:t1:tokens',
				cost,
				billing: { markupBps: 1_000 },
				turn: 't1',
			},
			onTurnCost,
		})
		expect(replayed).toBe(0)
		expect(onTurnCost).toHaveBeenCalledTimes(1)

		const byokCharged = await recordLedgerCharge({
			db: FAKE_DB,
			loaded,
			identity: { userId: 'user_1' },
			input: {
				meter: 'byok_fee',
				ref: 'turn:t2:byok',
				cost,
				billing: { markupBps: 2_500 },
				credential: 'byok',
			},
		})
		expect(byokCharged).toBe(0)
		expect(chargeMock).toHaveBeenLastCalledWith(
			FAKE_DB,
			expect.objectContaining({
				chargeMicroUsd: 0,
				baseMicroUsd: 0,
				credential: 'byok',
			}),
		)
	})
})

describe('HareVoiceController', () => {
	it('bypasses pipeline start_call when loaded and buffers/replays audio during cold pipeline start', async () => {
		const { deps, setLoaded } = makeVoiceDeps()
		const controller = new HareVoiceController(deps)
		const { connection } = makeConnection()
		const fallback = vi.fn()

		// Already loaded in pipeline mode -> immediate synchronous fallback.
		await controller.dispatchMessage(connection, JSON.stringify({ type: 'start_call' }), fallback)
		expect(fallback).toHaveBeenCalledTimes(1)

		// Cold start: resolve loaded asynchronously as pipeline mode while an audio frame arrives.
		fallback.mockClear()
		setLoaded(undefined)
		let resolveLoad!: (value: Loaded) => void
		deps.load = vi.fn(
			() =>
				new Promise<Loaded>((resolve) => {
					resolveLoad = resolve
				}),
		)
		const startRaw = JSON.stringify({ type: 'start_call' })
		const audioChunk = new Uint8Array([1, 2, 3, 4]).buffer
		await controller.dispatchMessage(connection, startRaw, fallback)
		await controller.dispatchMessage(connection, audioChunk, fallback)
		expect(fallback).not.toHaveBeenCalled()

		const loaded = makeLoaded({ voiceMode: 'pipeline' })
		setLoaded(loaded)
		resolveLoad(loaded)
		await vi.waitFor(() => expect(fallback).toHaveBeenCalledTimes(2))
		expect(fallback.mock.calls[0]?.[1]).toBe(startRaw)
		expect(fallback.mock.calls[1]?.[1]).toBeInstanceOf(ArrayBuffer)
	})

	it('cancels an in-flight start_call when end_call arrives before load finishes', async () => {
		const { deps, setLoaded } = makeVoiceDeps()
		setLoaded(undefined)
		let resolveLoad!: (value: Loaded) => void
		deps.load = vi.fn(
			() =>
				new Promise<Loaded>((resolve) => {
					resolveLoad = resolve
				}),
		)
		const controller = new HareVoiceController(deps)
		const { connection } = makeConnection()
		const fallback = vi.fn()

		await controller.dispatchMessage(connection, JSON.stringify({ type: 'start_call' }), fallback)
		await controller.dispatchMessage(connection, JSON.stringify({ type: 'end_call' }), fallback)
		resolveLoad(makeLoaded({ voiceMode: 'pipeline' }))
		await Promise.resolve()
		await Promise.resolve()

		expect(fallback).not.toHaveBeenCalled()
		expect(controller.hasActiveCalls()).toBe(false)
	})

	it('emits structured non-retryable errors on live-mode refusals', async () => {
		const { deps, setLoaded } = makeVoiceDeps({ isSubAgent: () => true })
		const liveLoaded = makeLoaded({
			voiceMode: 'live',
			liveModel: 'google/gemini-2.5-flash-native-audio-preview-12-2025',
		})
		setLoaded(liveLoaded)
		const controller = new HareVoiceController(deps)
		const { connection, sent } = makeConnection()

		await controller.dispatchMessage(connection, JSON.stringify({ type: 'start_call' }), vi.fn())
		await vi.waitFor(() => expect(sent).toHaveLength(1))
		expect(JSON.parse(sent[0] ?? '')).toEqual({
			type: 'error',
			message: 'Voice is disabled for sub-agents',
			retryable: false,
		})
	})

	it('meters pipeline calls, strips markdown in beforeSynthesize, filters short transcripts, and charges on end', async () => {
		const { deps, onAllCallsEnded, billingFor, charge } = makeVoiceDeps()
		const controller = new HareVoiceController(deps)
		const { connection } = makeConnection('conn_meter')

		expect(await controller.beforeCallStart(connection)).toBe(true)
		await controller.onCallStart(connection)
		expect(controller.hasActiveCalls()).toBe(true)

		expect(controller.afterTranscribe('hi', connection)).toBeNull()
		expect(controller.afterTranscribe('hello there', connection)).toBe('hello there')

		const spoken = controller.beforeSynthesize('**Hello** world', connection)
		expect(spoken).toBe('Hello world')

		await controller.onCallEnd(connection)
		expect(controller.hasActiveCalls()).toBe(false)
		expect(onAllCallsEnded).toHaveBeenCalledTimes(1)
		expect(billingFor).toHaveBeenCalledWith(expect.anything(), [
			'@cf/deepgram/flux',
			'@cf/deepgram/aura-2-en',
		])
		expect(charge).toHaveBeenCalledTimes(1)
		const chargeInput = (charge.mock.calls as unknown[][])[0]?.[1] as {
			meter: string
			model?: string
			qty?: { seconds: number; ttsChars: number }
		}
		expect(chargeInput.meter).toBe('voice_sec')
		expect(chargeInput.model).toBe('@cf/deepgram/flux')
		expect(chargeInput.qty?.ttsChars).toBe('Hello world'.length)
	})

	it('skips catalog model lookups on BYOK-only voice calls and closes cleanly on socket drop', async () => {
		const { deps, setLoaded, billingFor, charge } = makeVoiceDeps({
			byokLeg: vi.fn(() =>
				Promise.resolve<ByokLeg>({
					kind: 'byok',
					provider: 'openai',
					apiKey: 'sk-test',
				}),
			),
		})
		setLoaded(
			makeLoaded({
				sttModel: 'openai/whisper-1',
				ttsModel: 'openai/tts-1',
			}),
		)
		const controller = new HareVoiceController(deps)
		const { connection } = makeConnection('conn_byok')
		const superOnClose = vi.fn(() => Promise.resolve())

		await controller.onCallStart(connection)
		controller.beforeSynthesize('Hello from BYOK', connection)
		await controller.onClose(connection, superOnClose)

		expect(superOnClose).toHaveBeenCalledTimes(1)
		expect(controller.hasActiveCalls()).toBe(false)
		expect(billingFor).toHaveBeenCalledWith(expect.anything(), [])
		expect(charge).toHaveBeenCalledTimes(1)
		const chargeInput = (charge.mock.calls as unknown[][])[0]?.[1] as {
			meter: string
			model?: string
			qty?: { seconds: number; ttsChars: number }
		}
		expect(chargeInput.meter).toBe('voice_sec')
		expect(chargeInput.model).toBe('openai/whisper-1')
		expect(chargeInput.qty?.ttsChars).toBe('Hello from BYOK'.length)
	})
})
