import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { parseCatalog, parseGatewayCatalog, parseVoiceCatalog, ttsSpeakers } from '@hare/kit'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fixture from '../../kit/test/fixtures/workers-ai-models.json'
import {
	compareModelsNewestFirst,
	createDb,
	ensureFreshCatalog,
	offeredModels,
	offeredModelsByKind,
	refreshCatalog,
	toMicroUsd,
	validateVoiceConfig,
} from '../src'
import { modelCatalog } from '../src/schema'

const db = createDb(env.DB)

type FixtureEntry = { task?: { name?: string } }
const byTask = (task: string) =>
	(fixture as FixtureEntry[]).filter((entry) => entry.task?.name === task)

const fetchedFixture = {
	models: parseCatalog(byTask('Text Generation')),
	tts: parseVoiceCatalog(byTask('Text-to-Speech')),
	stt: parseVoiceCatalog(byTask('Automatic Speech Recognition')),
}

const fetchedAt = new Date('2026-12-20T00:00:00.000Z')

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('toMicroUsd', () => {
	it('converts decimal USD amounts to exact integer micro-USD without float drift', () => {
		expect(toMicroUsd(0)).toBe(0)
		expect(toMicroUsd(-0)).toBe(0)
		expect(toMicroUsd(0.0077)).toBe(7_700)
		expect(toMicroUsd(0.3)).toBe(300_000)
		expect(toMicroUsd(0.006)).toBe(6_000)
		expect(toMicroUsd(0.484)).toBe(484_000)
		expect(toMicroUsd(0.000513)).toBe(513)
		expect(toMicroUsd(1.4)).toBe(1_400_000)
		expect(toMicroUsd(0.0000005)).toBe(1)
		expect(toMicroUsd(0.0000004)).toBe(0)
		expect(toMicroUsd(0.0000015)).toBe(2)
	})

	it('throws on non-finite inputs', () => {
		expect(() => toMicroUsd(Number.NaN)).toThrow(RangeError)
		expect(() => toMicroUsd(Number.POSITIVE_INFINITY)).toThrow(RangeError)
	})
})

describe('refreshCatalog', () => {
	it('fills model_catalog from the Workers AI fixture with exact integer prices and TTS speakers', async () => {
		const count = await refreshCatalog(db, fetchedFixture, fetchedAt)
		expect(count).toBe(16)

		const rows = await db.select().from(modelCatalog)
		expect(rows).toHaveLength(16)
		expect(rows.every((r) => r.source === 'workers-ai')).toBe(true)
		expect(rows.every((r) => r.fetchedAt.getTime() === fetchedAt.getTime())).toBe(true)

		const [deepseek] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/deepseek-ai/deepseek-v4.1-flash-1214'))
		expect(deepseek?.price).toEqual({
			input: 300_000,
			cachedInput: 6_000,
			output: 1_200_000,
		})
		expect(deepseek?.efforts).toEqual(['none', 'low', 'high', 'max'])
		expect(deepseek?.functionCalling).toBe(true)

		const [llamaGuard] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/meta/llama-guard-3-8b'))
		expect(llamaGuard?.price).toEqual({
			input: 484_000,
			cachedInput: 484_000,
			output: 30_000,
		})
		expect(llamaGuard?.functionCalling).toBe(false)

		const [aura] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/deepgram/aura-1'))
		expect(aura?.price).toEqual({ 'per 1k characters': 15_000 })
		expect(aura?.voices).toEqual([...ttsSpeakers('@cf/deepgram/aura-1')])

		const [auraEs] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/deepgram/aura-2-es'))
		expect(auraEs?.voices).toEqual([...ttsSpeakers('@cf/deepgram/aura-2-es')])

		const [flux] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/deepgram/flux'))
		expect(flux?.price).toEqual({ 'per audio minute (websocket)': 7_700 })

		const [nova] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/deepgram/nova-3'))
		expect(nova?.price).toEqual({ 'per audio minute (websocket)': 9_200 })

		const [whisperTurbo] = await db
			.select()
			.from(modelCatalog)
			.where(eq(modelCatalog.id, '@cf/openai/whisper-large-v3-turbo'))
		expect(whisperTurbo?.price).toEqual({ 'per audio minute': 513 })
	})

	it('removes models the fetch no longer lists', async () => {
		const later = new Date('2026-12-20T06:00:00.000Z')
		const withoutAura = {
			...fetchedFixture,
			tts: fetchedFixture.tts.filter((m) => m.id !== '@cf/deepgram/aura-1'),
		}
		await refreshCatalog(db, withoutAura, later)
		const ids = (await db.select().from(modelCatalog)).map((r) => r.id)
		expect(ids).not.toContain('@cf/deepgram/aura-1')
		expect(ids).toHaveLength(15)
		await refreshCatalog(db, fetchedFixture, fetchedAt)
	})

	it('keeps the last good rows when a fetch fails or returns zero models', async () => {
		const before = await db.select().from(modelCatalog)
		expect(before).toHaveLength(16)

		expect(await refreshCatalog(db, null, new Date('2026-12-21T00:00:00.000Z'))).toBe(0)
		expect(
			await refreshCatalog(
				db,
				{ models: [], tts: [], stt: [] },
				new Date('2026-12-21T00:00:00.000Z'),
			),
		).toBe(0)

		const after = await db.select().from(modelCatalog)
		expect(after).toEqual(before)
	})
})

describe('offeredModels', () => {
	it('excludes unpriced models and chat models without function calling', async () => {
		const chat = await offeredModels(db, 'chat', new Date('2026-12-20T00:00:00.000Z'))
		const chatIds = chat.map((m) => m.id)

		// Unpriced models excluded
		expect(chatIds).not.toContain('@cf/utter-project/eurollm-9b-it')
		expect(chatIds).not.toContain('@cf/cloudflare/clairic-flash')
		// Chat model without function calling excluded
		expect(chatIds).not.toContain('@cf/meta/llama-guard-3-8b')
		// Not yet deprecated model included
		expect(chatIds).toContain('@cf/deepseek-ai/deepseek-v4.1-flash-1017')
		expect(chatIds).toContain('@cf/deepseek-ai/deepseek-v4.1-flash-1214')

		const stt = await offeredModels(db, 'stt', new Date('2026-12-20T00:00:00.000Z'))
		const sttIds = stt.map((m) => m.id)
		expect(sttIds).not.toContain('@cf/openai/whisper')
		expect(sttIds).toEqual([
			'@cf/deepgram/flux',
			'@cf/deepgram/nova-3',
			'@cf/openai/whisper-large-v3-turbo',
		])

		const tts = await offeredModels(db, 'tts', new Date('2026-12-20T00:00:00.000Z'))
		expect(tts.map((m) => m.id)).toEqual([
			'@cf/deepgram/aura-2-en',
			'@cf/deepgram/aura-2-es',
			'@cf/deepgram/aura-1',
		])
	})

	it('excludes models past their deprecation date', async () => {
		// On the deprecation date itself it is still offered
		const onDay = await offeredModels(db, 'chat', new Date('2026-12-28T12:00:00.000Z'))
		expect(onDay.map((m) => m.id)).toContain('@cf/deepseek-ai/deepseek-v4.1-flash-1017')

		// The day after it is excluded
		const afterDay = await offeredModels(db, 'chat', new Date('2026-12-29T00:00:00.000Z'))
		expect(afterDay.map((m) => m.id)).not.toContain('@cf/deepseek-ai/deepseek-v4.1-flash-1017')
		expect(afterDay.map((m) => m.id)).toContain('@cf/deepseek-ai/deepseek-v4.1-flash-1214')
	})

	it('validates voice models against the catalog and speakers against ttsSpeakers', async () => {
		const now = new Date('2026-12-20T00:00:00.000Z')
		expect(
			await validateVoiceConfig({
				db,
				sttModel: '@cf/deepgram/flux',
				ttsModel: '@cf/deepgram/aura-1',
				ttsSpeaker: 'asteria',
				now,
			}),
		).toBeNull()
		expect(
			await validateVoiceConfig({
				db,
				sttModel: '@cf/deepgram/nova-3',
				ttsModel: '@cf/deepgram/aura-2-es',
				ttsSpeaker: 'aquila',
				now,
			}),
		).toBeNull()

		// Unknown speaker for the chosen TTS model
		expect(
			await validateVoiceConfig({
				db,
				sttModel: '@cf/deepgram/flux',
				ttsModel: '@cf/deepgram/aura-1',
				ttsSpeaker: 'aquila',
				now,
			}),
		).toMatch(/speaker/i)

		// Unoffered TTS model
		expect(
			await validateVoiceConfig({
				db,
				sttModel: '@cf/deepgram/flux',
				ttsModel: '@cf/deepgram/not-real',
				ttsSpeaker: 'asteria',
				now,
			}),
		).toMatch(/tts/i)

		// Unoffered / unpriced STT model
		expect(
			await validateVoiceConfig({
				db,
				sttModel: '@cf/openai/whisper',
				ttsModel: '@cf/deepgram/aura-1',
				ttsSpeaker: 'asteria',
				now,
			}),
		).toMatch(/stt/i)
	})

	it('allows custom/BYOK voice models with any non-empty speaker while still rejecting invalid IDs', async () => {
		const now = new Date('2026-12-20T00:00:00.000Z')
		expect(
			await validateVoiceConfig({
				db,
				sttModel: 'openai/whisper-1',
				ttsModel: 'openai/gpt-4o-mini-tts',
				ttsSpeaker: 'marin',
				now,
			}),
		).toBeNull()
		expect(
			await validateVoiceConfig({
				db,
				sttModel: 'myproxy/faster-whisper',
				ttsModel: 'cfgateway/openai/gpt-4o-mini-tts',
				ttsSpeaker: 'custom-voice-1',
				now,
			}),
		).toBeNull()

		// Custom TTS model still requires a non-empty speaker
		expect(
			await validateVoiceConfig({
				db,
				sttModel: 'openai/whisper-1',
				ttsModel: 'openai/gpt-4o-mini-tts',
				ttsSpeaker: '   ',
				now,
			}),
		).toMatch(/speaker/i)

		// Invalid non-@cf/ model IDs are rejected
		expect(
			await validateVoiceConfig({
				db,
				sttModel: 'not-a-model',
				ttsModel: 'openai/gpt-4o-mini-tts',
				ttsSpeaker: 'marin',
				now,
			}),
		).toMatch(/stt/i)
		expect(
			await validateVoiceConfig({
				db,
				sttModel: 'openai/whisper-1',
				ttsModel: 'dynamic/tts',
				ttsSpeaker: 'marin',
				now,
			}),
		).toMatch(/tts/i)
		expect(
			await validateVoiceConfig({
				db,
				sttModel: '',
				ttsModel: 'openai/gpt-4o-mini-tts',
				ttsSpeaker: 'marin',
				now,
			}),
		).toMatch(/stt/i)
	})

	it('validateVoiceConfig looks up Workers AI models by primary-key id and refreshCatalog batches multi-row upserts', async () => {
		const queries: string[] = []
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'prepare') {
					return (sqlText: string) => {
						queries.push(sqlText)
						return target.prepare(sqlText)
					}
				}
				const value: unknown = Reflect.get(target, prop, target)
				return typeof value === 'function'
					? (value as (...args: unknown[]) => unknown).bind(target)
					: value
			},
		})
		const countedDb = createDb(wrappedD1)
		const now = new Date('2026-12-20T00:00:00.000Z')
		expect(
			await validateVoiceConfig({
				db: countedDb,
				sttModel: '@cf/deepgram/flux',
				ttsModel: '@cf/deepgram/aura-1',
				ttsSpeaker: 'asteria',
				now,
			}),
		).toBeNull()
		// Same Workers AI id for both fields still rejects the mismatched kind cleanly.
		expect(
			await validateVoiceConfig({
				db: countedDb,
				sttModel: '@cf/deepgram/flux',
				ttsModel: '@cf/deepgram/flux',
				ttsSpeaker: 'asteria',
				now,
			}),
		).toMatch(/tts/i)
		expect(queries).toHaveLength(2)
		expect(queries[0]).toContain('"model_catalog"."id" in')
		expect(queries[1]).toContain('"model_catalog"."id" =')

		// 16 fixture models upsert in 3 multi-row chunks (6+6+4) plus 1 workers-ai prune.
		queries.length = 0
		expect(await refreshCatalog(countedDb, fetchedFixture, fetchedAt)).toBe(16)
		expect(queries).toHaveLength(4)
	})
})

describe('ensureFreshCatalog', () => {
	it('fetches once and populates an empty catalog', async () => {
		await db.delete(modelCatalog)
		const fetch = vi.fn(async () => fetchedFixture)
		await ensureFreshCatalog(db, fetch, { now: fetchedAt })
		expect(fetch).toHaveBeenCalledTimes(1)
		const rows = await db.select().from(modelCatalog)
		expect(rows).toHaveLength(16)
		const chat = await offeredModels(db, 'chat', fetchedAt)
		expect(chat.length).toBeGreaterThan(0)
	})

	it('skips fetching when the stored catalog is fresh', async () => {
		const fetch = vi.fn(async () => fetchedFixture)
		const withinFiveMinutes = new Date(fetchedAt.getTime() + 4 * 60 * 1000)
		await ensureFreshCatalog(db, fetch, { now: withinFiveMinutes })
		expect(fetch).not.toHaveBeenCalled()
	})

	it('returns the last good rows when fetch throws on a stale catalog', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
		const before = await db.select().from(modelCatalog)
		expect(before).toHaveLength(16)
		const fetch = vi.fn(async () => {
			throw new Error('upstream boom')
		})
		const stale = new Date(fetchedAt.getTime() + 6 * 60 * 1000)
		await ensureFreshCatalog(db, fetch, { now: stale })
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(errorSpy).toHaveBeenCalledTimes(1)
		expect(await db.select().from(modelCatalog)).toEqual(before)
		errorSpy.mockRestore()
	})

	it('deduplicates concurrent refreshes into one fetch', async () => {
		await db.delete(modelCatalog)
		let resolveFetch!: (value: typeof fetchedFixture) => void
		const fetch = vi.fn(
			() =>
				new Promise<typeof fetchedFixture>((resolve) => {
					resolveFetch = resolve
				}),
		)
		const p1 = ensureFreshCatalog(db, fetch, { now: fetchedAt })
		const p2 = ensureFreshCatalog(db, fetch, { now: fetchedAt })
		// Let both readers pass catalogFetchedAt before resolving the single fetch.
		await new Promise((r) => setTimeout(r, 10))
		resolveFetch(fetchedFixture)
		await Promise.all([p1, p2])
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(await offeredModels(db, 'chat', fetchedAt)).not.toHaveLength(0)
	})

	it('serves a stale catalog immediately and refreshes it in the background', async () => {
		const before = await db.select().from(modelCatalog)
		expect(before.length).toBeGreaterThan(0)
		let resolveFetch!: (value: typeof fetchedFixture) => void
		const fetch = vi.fn(
			() =>
				new Promise<typeof fetchedFixture>((resolve) => {
					resolveFetch = resolve
				}),
		)
		const background: Promise<number>[] = []
		const stale = new Date(fetchedAt.getTime() + 6 * 60 * 1000)
		await ensureFreshCatalog(db, fetch, { now: stale, background: (p) => background.push(p) })
		// The reader returned before the fetch finished; the refresh was handed off.
		expect(background).toHaveLength(1)
		expect(fetch).toHaveBeenCalledTimes(1)
		resolveFetch(fetchedFixture)
		await background[0]
		const [row] = await db.select().from(modelCatalog).limit(1)
		expect(row?.fetchedAt.getTime()).toBe(stale.getTime())
	})
})

describe('gateway catalog refresh', () => {
	it('stores priced and unpriced gateway models, hides unpriced ones, and prunes per source', async () => {
		const t1 = new Date('2026-12-21T00:00:00.000Z')
		await refreshCatalog(
			db,
			{
				...fetchedFixture,
				gatewayModels: [
					{
						id: 'anthropic/test-priced',
						label: 'test-priced',
						price: { input: 3, cachedInput: 0.3, output: 15 },
						contextWindow: 200_000,
						functionCalling: true,
						efforts: [],
						effortMandatory: false,
						maxOutputTokens: null,
						supportsVision: false,
						supportsStructuredOutput: true,
						supportsReasoning: false,
						cacheWrite: null,
						deprecationDate: null,
						requiresWorkersPaid: false,
					},
					{
						id: 'openai/test-unpriced',
						label: 'test-unpriced',
						price: null,
						contextWindow: 128_000,
						functionCalling: true,
						efforts: [],
						effortMandatory: false,
						maxOutputTokens: null,
						supportsVision: false,
						supportsStructuredOutput: true,
						supportsReasoning: false,
						cacheWrite: null,
						deprecationDate: null,
						requiresWorkersPaid: false,
					},
				],
			},
			t1,
		)

		const offered = await offeredModels(db, 'chat', t1)
		const offeredIds = offered.map((m) => m.id)
		expect(offeredIds).toContain('anthropic/test-priced')
		expect(offeredIds).not.toContain('openai/test-unpriced')
		expect(offered.find((m) => m.id === 'anthropic/test-priced')).toMatchObject({
			source: 'gateway',
			price: { input: 3_000_000, cachedInput: 300_000, output: 15_000_000 },
		})

		// A Workers-AI-only refresh preserves existing gateway rows.
		const t2 = new Date('2026-12-21T01:00:00.000Z')
		await refreshCatalog(db, fetchedFixture, t2)
		const afterWorkersOnly = await offeredModels(db, 'chat', t2)
		expect(afterWorkersOnly.map((m) => m.id)).toContain('anthropic/test-priced')

		// An explicit gateway refresh prunes removed gateway rows.
		const t3 = new Date('2026-12-21T02:00:00.000Z')
		await refreshCatalog(db, { ...fetchedFixture, gatewayModels: [] }, t3)
		const afterPrune = await offeredModels(db, 'chat', t3)
		expect(afterPrune.map((m) => m.id)).not.toContain('anthropic/test-priced')
	})

	it('keeps stored gateway models when a refresh only brings back custom provider models', async () => {
		const t1 = new Date('2026-12-21T03:00:00.000Z')
		const publicModel = parseGatewayCatalog([
			{ id: 'anthropic/stored-gateway', pricing: { input: 3, output: 15 } },
		])[0]!
		const customModel = parseGatewayCatalog([
			{ id: 'custom-minimax/abab6.5s-chat', pricing: { input: 0.3, output: 1.2 } },
		])[0]!
		await refreshCatalog(db, { ...fetchedFixture, gatewayModels: [publicModel] }, t1)
		const t2 = new Date('2026-12-21T04:00:00.000Z')
		await refreshCatalog(
			db,
			{
				...fetchedFixture,
				gatewayModels: [customModel],
				gatewayModelsIncomplete: true,
			},
			t2,
		)
		const ids = (await offeredModels(db, 'chat', t2)).map((m) => m.id)
		expect(ids).toContain('anthropic/stored-gateway')
		expect(ids).toContain('custom-minimax/abab6.5s-chat')
	})

	it.each([
		{
			name: 'removes unlisted custom provider models while the public list fails',
			flags: { gatewayModelsIncomplete: true },
			kept: ['anthropic/stored-public', 'custom-minimax/listed'],
		},
		{
			name: 'keeps stored custom provider models when only their listing fails',
			flags: { customProviderModelsIncomplete: true },
			kept: ['custom-minimax/listed', 'custom-minimax/removed'],
		},
		{
			name: 'removes no gateway models when both listings fail',
			flags: { gatewayModelsIncomplete: true, customProviderModelsIncomplete: true },
			kept: ['anthropic/stored-public', 'custom-minimax/listed', 'custom-minimax/removed'],
		},
		{
			name: 'removes every unlisted gateway model when both listings succeed',
			flags: {},
			kept: ['custom-minimax/listed'],
		},
	])('$name', async ({ flags, kept }) => {
		await db.delete(modelCatalog)
		const gatewayModels = parseGatewayCatalog(
			['anthropic/stored-public', 'custom-minimax/listed', 'custom-minimax/removed'].map((id) => ({
				id,
				pricing: { input: 3, output: 15 },
			})),
		)
		await refreshCatalog(
			db,
			{ ...fetchedFixture, gatewayModels },
			new Date('2026-12-21T05:00:00.000Z'),
		)
		const later = new Date('2026-12-21T06:00:00.000Z')
		const listed = gatewayModels.filter((m) => m.id === 'custom-minimax/listed')
		await refreshCatalog(db, { ...fetchedFixture, gatewayModels: listed, ...flags }, later)
		const offered = await offeredModels(db, 'chat', later)
		expect(
			offered
				.filter((m) => m.source === 'gateway')
				.map((m) => m.id)
				.sort(),
		).toEqual(kept)
	})

	it('offeredModelsByKind matches offeredModels for chat, tts, and stt in one query', async () => {
		const t = new Date('2026-12-20T00:00:00.000Z')
		await refreshCatalog(db, fetchedFixture, t)
		const [chat, tts, stt, grouped] = await Promise.all([
			offeredModels(db, 'chat', t),
			offeredModels(db, 'tts', t),
			offeredModels(db, 'stt', t),
			offeredModelsByKind(db, t),
		])
		expect(grouped).toEqual({ chat, tts, stt })
	})

	it('coalesces concurrent ensureFreshCatalog calls across separate Drizzle wrappers on the same D1 binding', async () => {
		await db.delete(modelCatalog)
		let resolveFetch: ((value: typeof fetchedFixture) => void) | undefined
		let markStarted: (() => void) | undefined
		const fetchStarted = new Promise<void>((resolve) => {
			markStarted = resolve
		})
		const fetch = vi.fn(
			() =>
				new Promise<typeof fetchedFixture>((resolve) => {
					resolveFetch = resolve
					markStarted?.()
				}),
		)
		const dbA = createDb(env.DB)
		const dbB = createDb(env.DB)
		const p1 = ensureFreshCatalog(dbA, fetch, { now: fetchedAt })
		const p2 = ensureFreshCatalog(dbB, fetch, { now: fetchedAt })
		await fetchStarted
		await new Promise((resolve) => setTimeout(resolve, 25))
		resolveFetch?.(fetchedFixture)
		await Promise.all([p1, p2])
		expect(fetch).toHaveBeenCalledTimes(1)
	})
})

describe('compareModelsNewestFirst', () => {
	const sortIds = (models: ReadonlyArray<{ id: string; deprecationDate?: string | null }>) =>
		[...models]
			.map((m) => ({ id: m.id, deprecationDate: m.deprecationDate ?? null }))
			.sort(compareModelsNewestFirst)
			.map((m) => m.id)

	it('orders newer numeric versions first within a model family', () => {
		expect(
			sortIds([
				{ id: '@cf/deepgram/aura-1' },
				{ id: '@cf/deepgram/aura-2-es' },
				{ id: '@cf/deepgram/aura-2-en' },
				{ id: '@cf/deepgram/aura-10' },
			]),
		).toEqual([
			'@cf/deepgram/aura-10',
			'@cf/deepgram/aura-2-en',
			'@cf/deepgram/aura-2-es',
			'@cf/deepgram/aura-1',
		])
	})

	it('orders dotted and dated version segments descending', () => {
		expect(
			sortIds([
				{ id: '@cf/vendor/model-v4.1-flash-1017' },
				{ id: '@cf/vendor/model-v4.1-flash-1214' },
				{ id: '@cf/vendor/model-v4.2-flash-0101' },
				{ id: '@cf/vendor/model-v4.10-flash-0101' },
			]),
		).toEqual([
			'@cf/vendor/model-v4.10-flash-0101',
			'@cf/vendor/model-v4.2-flash-0101',
			'@cf/vendor/model-v4.1-flash-1214',
			'@cf/vendor/model-v4.1-flash-1017',
		])
	})

	it('places active models before models with an upcoming deprecation date', () => {
		expect(
			sortIds([
				{ id: '@cf/alpha/model-9', deprecationDate: '2026-12-31' },
				{ id: '@cf/beta/model-1', deprecationDate: null },
				{ id: '@cf/alpha/model-2', deprecationDate: null },
			]),
		).toEqual(['@cf/alpha/model-2', '@cf/beta/model-1', '@cf/alpha/model-9'])
	})

	it('groups different providers and families alphabetically', () => {
		expect(
			sortIds([
				{ id: '@cf/openai/whisper-large-v3-turbo' },
				{ id: '@cf/deepgram/nova-3' },
				{ id: '@cf/deepgram/flux' },
			]),
		).toEqual(['@cf/deepgram/flux', '@cf/deepgram/nova-3', '@cf/openai/whisper-large-v3-turbo'])
	})
})
