import { describe, expect, it, vi } from 'vitest'
import {
	CATALOG_MAX_AGE_MS,
	catalogIsStale,
	customProviderModels,
	defaultEffort,
	fetchCatalog,
	fetchGatewayCatalog,
	gatewayModelEfforts,
	isCustomProviderModelId,
	isGatewayModelId,
	type ModelSearch,
	parseCatalog,
	parseCustomProviderModelId,
	parseGatewayCatalog,
	parseGatewayCustomProviderCosts,
	parseGatewayCustomProviders,
	parseVoiceCatalog,
	SEED_CATALOG,
	ttsSpeakers,
	withCustomProviderModels,
} from '../src/catalog'
import recorded from './fixtures/workers-ai-models.json'

type Entry = { name: string; task: { name: string }; properties: unknown[] }
const fixture = () => structuredClone(recorded) as Entry[]
const ofTask = (task: string) => fixture().filter((m) => m.task.name === task)

/** The URL a fetch stub was called with. */
const urlOf = (input: Parameters<typeof fetch>[0]) =>
	typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

/** A JSON response, as a fetch stub returns it. */
const json = (body: unknown, status = 200) =>
	Promise.resolve(
		new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json' },
		}),
	)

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
			price: { input: 0.3, cachedInput: 0.006, output: 1.2, cacheWrite: null },
			contextWindow: 1_048_576,
			functionCalling: true,
			efforts: ['none', 'low', 'high', 'max'],
			effortMandatory: false,
			maxOutputTokens: null,
			supportsVision: false,
			supportsStructuredOutput: true,
			supportsReasoning: true,
			cacheWrite: null,
			deprecationDate: null,
			requiresWorkersPaid: true,
		})
		// No cached price listed: cached input costs the input price.
		expect(byId(GPT_OSS)).toMatchObject({
			price: { input: 0.35, cachedInput: 0.35, output: 0.75 },
			efforts: ['low', 'medium', 'high'],
			effortMandatory: true,
			maxOutputTokens: null,
			supportsVision: false,
			supportsStructuredOutput: true,
			supportsReasoning: true,
			cacheWrite: null,
		})
		expect(byId('@cf/deepseek-ai/deepseek-v4.1-flash-1017')?.deprecationDate).toBe('2026-12-28')
		// Input price only, and no tool calling.
		expect(byId('@cf/cloudflare/clairic-flash')).toMatchObject({
			price: null,
			functionCalling: false,
		})
		expect(byId(GEMMA)?.efforts).toEqual([])
	})

	it('reads capabilities: max output, vision, structured output, reasoning, cache-write price', () => {
		const [model] = parseCatalog([
			{
				name: '@cf/acme/caps',
				properties: [
					{ property_id: 'max_output_tokens', value: '8192' },
					{ property_id: 'vision', value: 'true' },
					{ property_id: 'structured_output', value: 'true' },
					{ property_id: 'reasoning', value: 'true' },
					{
						property_id: 'price',
						value: [
							{ unit: 'per M input tokens', price: 1, currency: 'USD' },
							{ unit: 'per M output tokens', price: 2, currency: 'USD' },
							{ unit: 'per M cache write tokens', price: 1.25, currency: 'USD' },
						],
					},
				],
			},
		])
		expect(model).toMatchObject({
			maxOutputTokens: 8192,
			supportsVision: true,
			supportsStructuredOutput: true,
			supportsReasoning: true,
			cacheWrite: 1.25,
		})
	})

	it('derives supportsStructuredOutput from the model id when the catalog omits it', () => {
		const [plain] = parseCatalog([{ name: '@cf/acme/plain', properties: [] }])
		expect(plain?.supportsStructuredOutput).toBe(true)
		const [mistral] = parseCatalog([
			{ name: '@cf/mistralai/mistral-small-3.1-24b-instruct', properties: [] },
		])
		expect(mistral?.supportsStructuredOutput).toBe(false)
		const [explicit] = parseCatalog([
			{
				name: '@cf/acme/explicit',
				properties: [{ property_id: 'structured_output', value: 'false' }],
			},
		])
		expect(explicit?.supportsStructuredOutput).toBe(false)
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

	it('fetches text, TTS, and STT catalog tasks concurrently', async () => {
		let inFlight = 0
		let maxInFlight = 0
		let release!: () => void
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		const all = fixture()
		const concurrentSearch: ModelSearch = {
			async models({ task, per_page, page }) {
				inFlight += 1
				maxInFlight = Math.max(maxInFlight, inFlight)
				if (inFlight === 3) release()
				await gate
				inFlight -= 1
				return all.filter((m) => m.task.name === task).slice((page - 1) * per_page, page * per_page)
			},
		}
		const fetched = await fetchCatalog(concurrentSearch)
		expect(maxInFlight).toBe(3)
		expect(fetched.models.map((m) => m.id)).toContain(DEEPSEEK)
		expect(fetched.tts).toHaveLength(3)
		expect(fetched.stt).toHaveLength(4)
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
			price: { input: 3, cachedInput: 0.3, output: 15, cacheWrite: null },
			contextWindow: 200_000,
			functionCalling: true,
			efforts: [],
			maxOutputTokens: null,
			supportsVision: false,
			supportsStructuredOutput: true,
			supportsReasoning: false,
			cacheWrite: null,
		})
		// Unpriced gateway models keep price: null so offeredModels excludes them.
		expect(parsed[1]?.price).toBeNull()
		expect(parsed[2]).toMatchObject({
			price: { input: 1.25, cachedInput: 1.25, output: 10 },
			efforts: ['low', 'medium', 'high'],
		})
	})

	it('leaves a model with a blank price unpriced instead of free', () => {
		const parsed = parseGatewayCatalog([
			{ id: 'acme/blank-token', pricing: { prompt: '', completion: ' ' }, context_length: '' },
			{ id: 'acme/blank-million', pricing: { input: '', output: '' } },
			{ id: 'acme/zero', pricing: { input: '0', output: 0 } },
		])
		expect(parsed.map((m) => m.price)).toEqual([
			null,
			null,
			{ input: 0, cachedInput: 0, output: 0, cacheWrite: null },
		])
		expect(parsed[0]?.contextWindow).toBeNull()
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

		const requested: string[] = []
		const models = await fetchGatewayCatalog({
			accountId: 'acc-1',
			apiToken: 'tok-1',
			gatewayId: 'hare',
			fetch: (input) => {
				requested.push(urlOf(input))
				return json({ result: [{ id: 'anthropic/test-model', pricing: { input: 3, output: 15 } }] })
			},
		})
		expect(requested[0]).toBe(
			'https://api.cloudflare.com/client/v4/accounts/acc-1/ai-gateway/gateways/hare/models',
		)
		expect(models).toHaveLength(1)
		expect(models[0]?.id).toBe('anthropic/test-model')
	})
})

describe('AI Gateway custom providers', () => {
	it('accepts only custom-<slug>/<model> ids', () => {
		expect(parseCustomProviderModelId('custom-minimax/abab6.5s-chat')).toEqual({
			providerSlug: 'minimax',
			model: 'abab6.5s-chat',
		})
		expect(isCustomProviderModelId('custom-minimax/MiniMax-Text-01')).toBe(true)
		expect(isCustomProviderModelId('custom-a/b.c:d@e-f')).toBe(true)
		// Cloudflare's slug schema allows underscores as well as letters, digits and hyphens.
		expect(parseCustomProviderModelId('custom-my_provider/model')).toEqual({
			providerSlug: 'my_provider',
			model: 'model',
		})
		expect(isCustomProviderModelId('custom-a_b-c/model')).toBe(true)
		expect(isCustomProviderModelId('custom-_provider_/model')).toBe(true)
		// Not a custom provider id, or a slug or model that could carry a path, query or fragment.
		for (const id of [
			'custom-minimax',
			'custom-minimax/',
			'custom-/model',
			'custom-minimax/a/b',
			'custom-../model',
			'custom-a..b/model',
			'custom-my/provider/model',
			'custom-minimax/../secret',
			'custom-minimax/model?x=1',
			'custom-minimax/model#f',
			'custom-minimax/ model',
			`custom-minimax/${'m'.repeat(129)}`,
			`custom-${'s'.repeat(65)}/model`,
			'minimax/model',
			'@cf/minimax/model',
			'dynamic/custom-minimax',
		]) {
			expect(parseCustomProviderModelId(id)).toBeNull()
			expect(isCustomProviderModelId(id)).toBe(false)
		}
	})

	it('reads enabled providers and drops their base URLs and headers', () => {
		const providers = parseGatewayCustomProviders({
			result: [
				{
					id: 'prov-1',
					name: 'MiniMax',
					slug: 'minimax',
					base_url: 'https://api.minimax.example',
					headers: { authorization: 'Bearer super-secret' },
					enable: true,
				},
				{ id: 'prov-2', name: 'Off', slug: 'off', enable: false },
				{ id: 'prov-3', name: 'No slug', slug: 'not a slug', enable: true },
				{ id: '', slug: 'blank-id', enable: true },
			],
		})
		expect(providers).toEqual([{ id: 'prov-1', slug: 'minimax', name: 'MiniMax' }])
		expect(JSON.stringify(providers)).not.toContain('super-secret')
		expect(JSON.stringify(providers)).not.toContain('api.minimax.example')
	})

	it('keeps enabled exact-model pricing rules with a positive price on both sides', () => {
		const prices = parseGatewayCustomProviderCosts({
			result: [
				{
					account_provider_id: 'prov-1',
					model: 'abab6.5s-chat',
					model_rule: 'equals',
					cost_in: 0.0000003,
					cost_out: 0.0000012,
					enable: true,
				},
				{
					account_provider_id: 'prov-1',
					model: 'breakdown-only',
					cost_type: 'tokens',
					token_pricing: {
						input_tokens: 0.000002,
						output_tokens: 0.000008,
						input_cached_tokens: 0.0000002,
					},
					enable: true,
				},
				{ account_provider_id: 'prov-1', model: 'no-output', cost_in: 1, enable: true },
				{ account_provider_id: 'prov-1', model: 'free', cost_in: 0, cost_out: 0, enable: true },
				{
					account_provider_id: 'prov-1',
					model: 'disabled',
					cost_in: 1,
					cost_out: 2,
					enable: false,
				},
				{
					account_provider_id: 'prov-1',
					model: 'prefixed',
					model_rule: 'starts-with',
					cost_in: 1,
					cost_out: 2,
					enable: true,
				},
				{ account_provider_id: 'prov-1', model: 'a/b', cost_in: 1, cost_out: 2, enable: true },
			],
		})
		expect(prices).toEqual([
			{
				providerId: 'prov-1',
				model: 'abab6.5s-chat',
				inputPerToken: 0.0000003,
				cachedInputPerToken: null,
				outputPerToken: 0.0000012,
			},
			{
				providerId: 'prov-1',
				model: 'breakdown-only',
				inputPerToken: 0.000002,
				cachedInputPerToken: 0.0000002,
				outputPerToken: 0.000008,
			},
		])
	})

	it('treats a missing enable flag as enabled and still skips explicit false', () => {
		const providers = parseGatewayCustomProviders({
			result: [
				{ id: 'prov-1', name: 'MiniMax', slug: 'minimax' },
				{ id: 'prov-2', name: 'Off', slug: 'off', enable: false },
				{ id: 'prov-3', name: 'Off string', slug: 'off-string', enable: 'false' },
			],
		})
		expect(providers).toEqual([{ id: 'prov-1', slug: 'minimax', name: 'MiniMax' }])
		const prices = parseGatewayCustomProviderCosts({
			result: [
				{
					account_provider_id: 'prov-1',
					model: 'abab6.5s-chat',
					cost_in: 0.0000003,
					cost_out: 0.0000012,
				},
				{
					account_provider_id: 'prov-1',
					model: 'off',
					cost_in: 1,
					cost_out: 2,
					enable: false,
				},
				{
					account_provider_id: 'prov-1',
					model: 'off-string',
					cost_in: 1,
					cost_out: 2,
					enable: 'false',
				},
			],
		})
		expect(prices.map((p) => p.model)).toEqual(['abab6.5s-chat'])
	})

	it('offers custom models when providers and costs omit enable', async () => {
		const models = await fetchGatewayCatalog({
			accountId: 'acc-1',
			apiToken: 'tok-1',
			gatewayId: 'hare',
			fetch: (input) => {
				const url = urlOf(input)
				if (url.includes('/custom-providers/costs')) {
					return json({
						result: [
							{
								account_provider_id: 'prov-1',
								model: 'abab6.5s-chat',
								cost_in: 0.0000003,
								cost_out: 0.0000012,
							},
						],
					})
				}
				if (url.includes('/custom-providers')) {
					return json({
						result: [{ id: 'prov-1', name: 'MiniMax', slug: 'minimax' }],
					})
				}
				return json({ result: [{ id: 'anthropic/test-model', pricing: { input: 3, output: 15 } }] })
			},
		})
		expect(models.map((m) => m.id)).toEqual([
			'anthropic/test-model',
			'custom-minimax/abab6.5s-chat',
		])
	})

	it('prices custom provider models per million tokens and skips anything it cannot price', () => {
		const providers = [{ id: 'prov-1', slug: 'minimax', name: 'MiniMax' }]
		const models = customProviderModels({
			providers,
			prices: [
				{
					providerId: 'prov-1',
					model: 'abab6.5s-chat',
					inputPerToken: 0.0000003,
					cachedInputPerToken: null,
					outputPerToken: 0.0000012,
				},
				{
					providerId: 'prov-1',
					model: 'cached',
					inputPerToken: 0.000002,
					cachedInputPerToken: 0.0000002,
					outputPerToken: 0.000008,
				},
				// Priced twice: Hare cannot tell which rule the gateway would charge.
				{
					providerId: 'prov-1',
					model: 'twice',
					inputPerToken: 0.000001,
					cachedInputPerToken: null,
					outputPerToken: 0.000002,
				},
				{
					providerId: 'prov-1',
					model: 'twice',
					inputPerToken: 0.000009,
					cachedInputPerToken: null,
					outputPerToken: 0.000009,
				},
				// Disabled or unknown provider, and a price that rounds to zero micro-USD.
				{
					providerId: 'prov-2',
					model: 'other',
					inputPerToken: 0.000001,
					cachedInputPerToken: null,
					outputPerToken: 0.000002,
				},
				{
					providerId: 'prov-1',
					model: 'dust',
					inputPerToken: 1e-13,
					cachedInputPerToken: null,
					outputPerToken: 1e-13,
				},
			],
		})
		expect(models).toEqual([
			{
				id: 'custom-minimax/abab6.5s-chat',
				label: 'MiniMax · abab6.5s-chat',
				price: { input: 0.3, cachedInput: 0.3, output: 1.2, cacheWrite: null },
				contextWindow: null,
				functionCalling: true,
				efforts: [],
				effortMandatory: false,
				maxOutputTokens: null,
				supportsVision: false,
				supportsStructuredOutput: false,
				supportsReasoning: false,
				cacheWrite: null,
				deprecationDate: null,
				requiresWorkersPaid: false,
			},
			{
				id: 'custom-minimax/cached',
				label: 'MiniMax · cached',
				price: { input: 2, cachedInput: 0.2, output: 8, cacheWrite: null },
				contextWindow: null,
				functionCalling: true,
				efforts: [],
				effortMandatory: false,
				maxOutputTokens: null,
				supportsVision: false,
				supportsStructuredOutput: false,
				supportsReasoning: false,
				cacheWrite: null,
				deprecationDate: null,
				requiresWorkersPaid: false,
			},
		])
	})

	it('keeps the catalog price and fills in only the unpriced custom provider model', () => {
		const catalog = parseGatewayCatalog({
			result: [
				{ id: 'custom-minimax/priced', pricing: { input: 1, output: 2 } },
				{ id: 'custom-minimax/unpriced', pricing: { prompt: 0.000002 } },
			],
		})
		const custom = customProviderModels({
			providers: [{ id: 'prov-1', slug: 'minimax', name: 'MiniMax' }],
			prices: [
				{
					providerId: 'prov-1',
					model: 'priced',
					inputPerToken: 0.0000009,
					cachedInputPerToken: null,
					outputPerToken: 0.0000009,
				},
				{
					providerId: 'prov-1',
					model: 'unpriced',
					inputPerToken: 0.0000003,
					cachedInputPerToken: null,
					outputPerToken: 0.0000012,
				},
				{
					providerId: 'prov-1',
					model: 'rule-only',
					inputPerToken: 0.0000005,
					cachedInputPerToken: null,
					outputPerToken: 0.0000015,
				},
			],
		})
		const merged = withCustomProviderModels(catalog, custom)
		expect(merged.map((m) => [m.id, m.price])).toEqual([
			['custom-minimax/priced', { input: 1, cachedInput: 1, output: 2, cacheWrite: null }],
			['custom-minimax/unpriced', { input: 0.3, cachedInput: 0.3, output: 1.2, cacheWrite: null }],
			['custom-minimax/rule-only', { input: 0.5, cachedInput: 0.5, output: 1.5, cacheWrite: null }],
		])
	})

	it('lists custom provider models with the gateway catalog', async () => {
		const requested: string[] = []
		const models = await fetchGatewayCatalog({
			accountId: 'acc-1',
			apiToken: 'tok-1',
			gatewayId: 'hare',
			fetch: (input) => {
				const url = urlOf(input)
				requested.push(url)
				if (url.includes('/custom-providers/costs')) {
					return json({
						result: [
							{
								account_provider_id: 'prov-1',
								model: 'abab6.5s-chat',
								cost_in: 0.0000003,
								cost_out: 0.0000012,
								enable: true,
							},
						],
					})
				}
				if (url.includes('/custom-providers')) {
					return json({
						result: [
							{
								id: 'prov-1',
								name: 'MiniMax',
								slug: 'minimax',
								base_url: 'https://api.minimax.example',
								enable: true,
							},
						],
					})
				}
				return json({ result: [{ id: 'anthropic/test-model', pricing: { input: 3, output: 15 } }] })
			},
		})
		expect(requested).toEqual([
			'https://api.cloudflare.com/client/v4/accounts/acc-1/ai-gateway/gateways/hare/models',
			'https://api.cloudflare.com/client/v4/accounts/acc-1/ai-gateway/custom-providers?enable=true&per_page=100&page=1',
			'https://api.cloudflare.com/client/v4/accounts/acc-1/ai-gateway/custom-providers/costs?enable=true&per_page=100&page=1',
		])
		expect(models.map((m) => m.id)).toEqual([
			'anthropic/test-model',
			'custom-minimax/abab6.5s-chat',
		])
		expect(models[1]).toMatchObject({ price: { input: 0.3, cachedInput: 0.3, output: 1.2 } })
	})

	it('keeps the gateway catalog when the custom providers request returns 403', async () => {
		const models = await fetchGatewayCatalog({
			accountId: 'acc-1',
			apiToken: 'tok-1',
			gatewayId: 'hare',
			fetch: (input) => {
				const url = urlOf(input)
				if (url.includes('/custom-providers')) return json({ success: false }, 403)
				return json({ result: [{ id: 'anthropic/test-model', pricing: { input: 3, output: 15 } }] })
			},
		})
		expect(models.map((m) => m.id)).toEqual(['anthropic/test-model'])
	})

	it('keeps the gateway catalog when the custom provider costs request returns 500', async () => {
		const requested: string[] = []
		const models = await fetchGatewayCatalog({
			accountId: 'acc-1',
			apiToken: 'tok-1',
			gatewayId: 'hare',
			fetch: (input) => {
				const url = urlOf(input)
				requested.push(url)
				if (url.includes('/custom-providers/costs')) return json({ success: false }, 500)
				if (url.includes('/custom-providers')) {
					return json({
						result: [{ id: 'prov-1', name: 'MiniMax', slug: 'minimax', enable: true }],
					})
				}
				return json({ result: [{ id: 'anthropic/test-model', pricing: { input: 3, output: 15 } }] })
			},
		})
		expect(models.map((m) => m.id)).toEqual(['anthropic/test-model'])
		expect(requested).toContain(
			'https://api.cloudflare.com/client/v4/accounts/acc-1/ai-gateway/custom-providers/costs?enable=true&per_page=100&page=1',
		)
	})

	it.each([
		{ failing: '/custom-providers?', reported: 1 },
		{ failing: '/custom-providers/costs?', reported: 1 },
		{ failing: '/custom-providers', reported: 1 },
		{ failing: '/gateways/hare/models', reported: 0 },
	])('reports a failed custom listing when $failing fails: $reported', async (row) => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		try {
			const onCustomProviderFailure = vi.fn()
			await fetchGatewayCatalog({
				accountId: 'acc-1',
				apiToken: 'tok-1',
				gatewayId: 'hare',
				onCustomProviderFailure,
				fetch: (input) =>
					urlOf(input).includes(row.failing) ? json({ success: false }, 500) : json({ result: [] }),
			})
			expect(onCustomProviderFailure).toHaveBeenCalledTimes(row.reported)
		} finally {
			warn.mockRestore()
		}
	})

	it('reports a failed gateway catalog request and still returns custom provider models', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		try {
			const failures: (number | undefined)[] = []
			const models = await fetchGatewayCatalog({
				accountId: 'acc-1',
				apiToken: 'tok-1',
				gatewayId: 'hare',
				onPublicCatalogFailure: (status) => failures.push(status),
				fetch: (input) => {
					const url = urlOf(input)
					if (url.endsWith('/gateways/hare/models')) return json({ success: false }, 404)
					if (url.includes('/custom-providers/costs')) {
						return json({
							result: [
								{
									account_provider_id: 'prov-1',
									model: 'abab6.5s-chat',
									cost_in: 0.0000003,
									cost_out: 0.0000012,
								},
							],
						})
					}
					return json({
						result: [{ id: 'prov-1', name: 'MiniMax', slug: 'minimax', enable: true }],
					})
				},
			})
			expect(failures).toEqual([404])
			expect(models.map((m) => m.id)).toEqual(['custom-minimax/abab6.5s-chat'])
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining('public catalog request failed with status 404'),
			)
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining('keeping stored public gateway models'),
			)
		} finally {
			warn.mockRestore()
		}
	})

	it.each([
		{
			name: 'rejects',
			publicList: () => Promise.reject(new Error('network down')),
		},
		{
			name: 'throws',
			publicList: () => {
				throw new Error('network down')
			},
		},
		{
			name: 'returns a non-JSON body',
			publicList: () => Promise.resolve(new Response('not json', { status: 200 })),
		},
	])('treats a public catalog request that $name like a failed status', async ({ publicList }) => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		try {
			const onPublicCatalogFailure = vi.fn()
			const models = await fetchGatewayCatalog({
				accountId: 'acc-1',
				apiToken: 'tok-1',
				gatewayId: 'hare',
				onPublicCatalogFailure,
				fetch: (input) => {
					const url = urlOf(input)
					if (url.endsWith('/gateways/hare/models')) return publicList()
					if (url.includes('/custom-providers/costs')) {
						return json({
							result: [
								{
									account_provider_id: 'prov-1',
									model: 'abab6.5s-chat',
									cost_in: 0.0000003,
									cost_out: 0.0000012,
								},
							],
						})
					}
					return json({
						result: [{ id: 'prov-1', name: 'MiniMax', slug: 'minimax', enable: true }],
					})
				},
			})
			expect(onPublicCatalogFailure).toHaveBeenCalledTimes(1)
			expect(onPublicCatalogFailure).toHaveBeenCalledWith()
			expect(models.map((m) => m.id)).toEqual(['custom-minimax/abab6.5s-chat'])
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('public catalog request failed'))
			expect(warn).not.toHaveBeenCalledWith(expect.stringContaining(' with status '))
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining('keeping stored public gateway models'),
			)
		} finally {
			warn.mockRestore()
		}
	})
})
