import { describe, expect, it } from 'vitest'
import {
	CATALOG_MAX_AGE_MS,
	catalogIsStale,
	defaultEffort,
	fetchCatalog,
	fetchGatewayCatalog,
	gatewayModelEfforts,
	isGatewayModelId,
	type ModelSearch,
	parseCatalog,
	parseGatewayCatalog,
	parseVoiceCatalog,
	SEED_CATALOG,
	ttsSpeakers,
} from '../src/catalog'
import recorded from './fixtures/workers-ai-models.json'

type Entry = { name: string; task: { name: string }; properties: unknown[] }
const fixture = () => structuredClone(recorded) as Entry[]
const ofTask = (task: string) => fixture().filter((m) => m.task.name === task)

const DEEPSEEK = '@cf/deepseek-ai/deepseek-v4.1-flash-1214'
const GPT_OSS = '@cf/openai/gpt-oss-120b'
const GEMMA = '@cf/google/gemma-4-26b-a4b-it'

/** A model search over the recorded catalog, paging like the binding. */
function modelSearch(response: Entry[] | 'fail' = fixture()): ModelSearch & { calls: number } {
	return {
		calls: 0,
		async models({ task, per_page, page }) {
			this.calls++
			if (response === 'fail') throw new Error('model search is down')
			return response
				.filter((m) => m.task.name === task)
				.slice((page - 1) * per_page, page * per_page)
		},
	}
}

describe('catalog parsing', () => {
	const catalog = parseCatalog(ofTask('Text Generation'))
	const byId = (id: string) => catalog.find((m) => m.id === id)

	it('reads prices, context window, tool calling, efforts and deprecation from the recorded response', () => {
		expect(byId(DEEPSEEK)).toEqual({
			id: DEEPSEEK,
			label: 'deepseek-v4.1-flash-1214',
			price: { input: 0.3, cachedInput: 0.006, output: 1.2 },
			contextWindow: 1_048_576,
			functionCalling: true,
			efforts: ['none', 'low', 'high', 'max'],
			effortMandatory: false,
			deprecationDate: null,
			requiresWorkersPaid: true,
		})
		// No cached price listed: cached input costs the input price.
		expect(byId(GPT_OSS)).toMatchObject({
			price: { input: 0.35, cachedInput: 0.35, output: 0.75 },
			efforts: ['low', 'medium', 'high'],
			effortMandatory: true,
		})
		expect(byId('@cf/deepseek-ai/deepseek-v4.1-flash-1017')?.deprecationDate).toBe('2026-12-28')
		// Input price only, and no tool calling.
		expect(byId('@cf/cloudflare/clairic-flash')).toMatchObject({
			price: null,
			functionCalling: false,
		})
		expect(byId(GEMMA)?.efforts).toEqual([])
	})

	it('matches the seed for the models Tern shipped with', () => {
		for (const seed of SEED_CATALOG) expect(byId(seed.id)).toEqual(seed)
	})

	it("accepts structured values spelled as JSON strings, as the binding's types declare them", () => {
		const [model] = parseCatalog([
			{
				name: '@cf/acme/strings',
				properties: [
					{
						property_id: 'price',
						value: JSON.stringify([
							{ unit: 'per M input tokens', price: 1, currency: 'USD' },
							{ unit: 'per M output tokens', price: 2, currency: 'USD' },
						]),
					},
					{
						property_id: 'reasoning_effort',
						value: JSON.stringify({ supported_efforts: ['low', 'none'], mandatory: true }),
					},
				],
			},
		])
		expect(model).toMatchObject({
			price: { input: 1, cachedInput: 1, output: 2 },
			// Reasoning that cannot be turned off is never offered "none".
			efforts: ['low'],
			contextWindow: null,
			functionCalling: false,
		})
	})

	it('skips entries without a Workers AI id and answers [] for a non-list', () => {
		expect(parseCatalog([{ name: 'openai/gpt-5' }, { properties: [] }, null])).toEqual([])
		expect(parseCatalog({ result: [] })).toEqual([])
	})

	it('defaults to the lowest effort a model takes, other than off', () => {
		expect(defaultEffort({ efforts: ['none', 'low', 'high', 'max'] })).toBe('low')
		expect(defaultEffort({ efforts: ['low', 'medium', 'high'] })).toBe('low')
		expect(defaultEffort({ efforts: ['none'] })).toBe('none')
		expect(defaultEffort({ efforts: [] })).toBeNull()
	})

	it('knows the efforts of gateway Gemini models from their id', () => {
		expect(gatewayModelEfforts('google/gemini-3-pro')).toEqual(['low', 'medium', 'high'])
		expect(gatewayModelEfforts('anthropic/claude-sonnet-5-5')).toEqual([])
	})
})

describe('speech catalog', () => {
	it('reads TTS models at their per-character price', () => {
		expect(parseVoiceCatalog(ofTask('Text-to-Speech'))).toEqual([
			{
				id: '@cf/deepgram/aura-2-es',
				label: 'aura-2-es',
				price: { usd: 0.03, unit: 'per 1k characters' },
			},
			{
				id: '@cf/deepgram/aura-1',
				label: 'aura-1',
				price: { usd: 0.015, unit: 'per 1k characters' },
			},
			{
				id: '@cf/deepgram/aura-2-en',
				label: 'aura-2-en',
				price: { usd: 0.03, unit: 'per 1k characters' },
			},
		])
	})

	it('prices STT models per WebSocket minute when listed, since calls stream', () => {
		const stt = parseVoiceCatalog(ofTask('Automatic Speech Recognition'))
		const price = (id: string) => stt.find((m) => m.id === id)?.price
		expect(price('@cf/deepgram/nova-3')).toEqual({
			usd: 0.0092,
			unit: 'per audio minute (websocket)',
		})
		expect(price('@cf/openai/whisper-large-v3-turbo')).toEqual({
			usd: 0.000513,
			unit: 'per audio minute',
		})
		expect(price('@cf/openai/whisper')).toBeNull()
	})

	it('lists the speakers of each TTS model the voice pipeline drives', () => {
		expect(ttsSpeakers('@cf/deepgram/aura-1')[0]).toBe('asteria')
		expect(ttsSpeakers('@cf/deepgram/aura-2-en')).toContain('luna')
		expect(ttsSpeakers('@cf/deepgram/aura-2-es')).toContain('aquila')
		expect(ttsSpeakers('@cf/unknown/tts')).toEqual([])
	})
})

describe('fetchCatalog', () => {
	it('fetches chat, TTS and STT models', async () => {
		const fetched = await fetchCatalog(modelSearch())
		expect(fetched.models.map((m) => m.id)).toContain(DEEPSEEK)
		expect(fetched.tts).toHaveLength(3)
		expect(fetched.stt).toHaveLength(4)
	})

	it('pages until a short page', async () => {
		const many = Array.from({ length: 150 }, (_, i) => ({
			name: `@cf/acme/m${i}`,
			task: { name: 'Text Generation' },
			properties: [],
		}))
		const search = modelSearch([...many, ...fixture()])
		const fetched = await fetchCatalog(search)
		expect(fetched.models).toHaveLength(150 + 9)
		// Two text pages, then one each for TTS and STT.
		expect(search.calls).toBe(4)
	})

	it('throws on a failed or empty answer so the caller keeps its last good catalog', async () => {
		await expect(fetchCatalog(modelSearch('fail'))).rejects.toThrow('model search is down')
		await expect(fetchCatalog(modelSearch([]))).rejects.toThrow('no text models')
		await expect(fetchCatalog(modelSearch(ofTask('Text Generation')))).rejects.toThrow(
			'no speech models',
		)
	})

	it('is stale when never fetched or older than a day', () => {
		const now = Date.UTC(2026, 11, 20)
		expect(catalogIsStale(null, now)).toBe(true)
		expect(catalogIsStale(now - CATALOG_MAX_AGE_MS, now)).toBe(false)
		expect(catalogIsStale(now - CATALOG_MAX_AGE_MS - 1, now)).toBe(true)
	})
})

describe('AI Gateway catalog', () => {
	it('parses priced and unpriced gateway entries and rejects non-gateway ids', () => {
		expect(isGatewayModelId('anthropic/test-model')).toBe(true)
		expect(isGatewayModelId('openai/test-model')).toBe(true)
		expect(isGatewayModelId('google/test-model')).toBe(true)
		expect(isGatewayModelId('@cf/google/test-model')).toBe(false)
		expect(isGatewayModelId('dynamic/my-route')).toBe(false)
		expect(isGatewayModelId('bare-model')).toBe(false)

		const parsed = parseGatewayCatalog({
			result: [
				{
					id: 'anthropic/test-priced',
					pricing: { prompt: 0.000003, completion: 0.000015, input_cache_read: 0.0000003 },
					context_length: 200_000,
				},
				{
					id: 'openai/test-unpriced',
					pricing: { prompt: 0.000002 },
					context_length: 128_000,
				},
				{
					id: 'google/gemini-test',
					pricing: { input: 1.25, output: 10 },
				},
				{ id: '@cf/acme/skip', pricing: { input: 1, output: 2 } },
				{ id: 'dynamic/skip', pricing: { input: 1, output: 2 } },
				{ id: 'bare', pricing: { input: 1, output: 2 } },
			],
		})

		expect(parsed.map((m) => m.id)).toEqual([
			'anthropic/test-priced',
			'openai/test-unpriced',
			'google/gemini-test',
		])
		expect(parsed[0]).toMatchObject({
			price: { input: 3, cachedInput: 0.3, output: 15 },
			contextWindow: 200_000,
			functionCalling: true,
			efforts: [],
		})
		// Unpriced gateway models keep price: null so offeredModels excludes them.
		expect(parsed[1]?.price).toBeNull()
		expect(parsed[2]).toMatchObject({
			price: { input: 1.25, cachedInput: 1.25, output: 10 },
			efforts: ['low', 'medium', 'high'],
		})
	})

	it('refuses blank or default gateway ids and calls the named gateway endpoint', async () => {
		await expect(
			fetchGatewayCatalog({ accountId: 'acc', apiToken: 'tok', gatewayId: 'default' }),
		).rejects.toThrow(/named gateway/)
		await expect(
			fetchGatewayCatalog({ accountId: 'acc', apiToken: 'tok', gatewayId: '  DEFAULT  ' }),
		).rejects.toThrow(/named gateway/)
		await expect(
			fetchGatewayCatalog({ accountId: 'acc', apiToken: 'tok', gatewayId: '   ' }),
		).rejects.toThrow(/named gateway/)

		let requestedUrl = ''
		const models = await fetchGatewayCatalog({
			accountId: 'acc-1',
			apiToken: 'tok-1',
			gatewayId: 'hare',
			fetch: async (input) => {
				requestedUrl = String(input)
				return new Response(
					JSON.stringify({
						result: [{ id: 'anthropic/test-model', pricing: { input: 3, output: 15 } }],
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				)
			},
		})
		expect(requestedUrl).toBe(
			'https://api.cloudflare.com/client/v4/accounts/acc-1/ai-gateway/gateways/hare/models',
		)
		expect(models).toHaveLength(1)
		expect(models[0]?.id).toBe('anthropic/test-model')
	})
})
