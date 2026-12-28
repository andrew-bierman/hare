import { describe, expect, it } from 'vitest'
import { BYOK_DEFAULT_BASE_URLS, type ProviderFetch } from '../src/byok-endpoint'
import { listProviderModels } from '../src/byok-model-list'
import { probeProviderKey } from '../src/byok-probe'

const KEY = 'sk-test-key-abcdef123456'

/** A provider that records each request and answers with `status`. */
function provider(status: number | (() => Response | Promise<Response>)) {
	const calls: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = []
	const stub: ProviderFetch = async (url, init) => {
		calls.push({ url, headers: init.headers, redirect: init.redirect })
		return typeof status === 'number' ? new Response('{}', { status }) : status()
	}
	return { calls, fetch: stub }
}

describe('probeProviderKey', () => {
	it('asks each known vendor its model list with the key in that vendor’s header', async () => {
		for (const [name, header, value] of [
			['anthropic', 'x-api-key', KEY],
			['openai', 'authorization', `Bearer ${KEY}`],
			['google', 'x-goog-api-key', KEY],
			['minimax', 'authorization', `Bearer ${KEY}`],
		] as const) {
			const p = provider(200)
			expect(
				await probeProviderKey({ provider: name, apiKey: KEY, baseUrl: null, fetch: p.fetch }),
			).toEqual({ status: 'valid' })
			expect(p.calls).toHaveLength(1)
			expect(p.calls[0].url, name).toBe(`${BYOK_DEFAULT_BASE_URLS[name]}/models`)
			expect(p.calls[0].headers[header], name).toBe(value)
			expect(p.calls[0].redirect).toBe('manual')
		}
	})

	it('asks the customer’s own gateway when a base URL is saved, whatever the provider is called', async () => {
		for (const [name, baseUrl, header] of [
			['openrouter', 'https://openrouter.ai/api/v1/', 'authorization'],
			['litellm', 'https://litellm.acme.dev/v1', 'authorization'],
			['openai', 'https://gateway.ai.cloudflare.com/v1/acct/gw/openai', 'authorization'],
			['mygw', 'https://gateway.ai.cloudflare.com/v1/acct/gw/anthropic/v1', 'x-api-key'],
			['anthropic', 'https://proxy.acme.dev/v1', 'x-api-key'],
			['anthropic-team-b', 'https://api.anthropic.com/v1', 'x-api-key'],
		] as const) {
			const p = provider(200)
			expect(
				await probeProviderKey({ provider: name, apiKey: KEY, baseUrl, fetch: p.fetch }),
			).toEqual({ status: 'valid' })
			expect(p.calls[0].url, name).toBe(`${baseUrl.replace(/\/+$/, '')}/models`)
			expect(p.calls[0].headers[header], name).toContain(KEY)
		}
	})

	it('reports a refused key as invalid, without repeating the key', async () => {
		for (const status of [401, 403]) {
			const verdict = await probeProviderKey({
				provider: 'openai',
				apiKey: KEY,
				baseUrl: null,
				fetch: provider(status).fetch,
			})
			expect(verdict).toEqual({
				status: 'invalid',
				detail: `api.openai.com refused the key (HTTP ${status}).`,
			})
			expect(JSON.stringify(verdict)).not.toContain(KEY)
		}
	})

	it('reports a key Google answers with HTTP 400 as invalid, but not every bad request', async () => {
		const ask = (reason: string) =>
			probeProviderKey({
				provider: 'google',
				apiKey: KEY,
				baseUrl: null,
				fetch: provider(() =>
					Response.json({ error: { code: 400, details: [{ reason }] } }, { status: 400 }),
				).fetch,
			})
		expect(await ask('API_KEY_INVALID')).toEqual({
			status: 'invalid',
			detail: 'generativelanguage.googleapis.com refused the key (HTTP 400).',
		})
		expect(await ask('SOMETHING_ELSE')).toEqual({ status: 'valid' })
	})

	it('reports a provider that fails, redirects or never answers as unreachable', async () => {
		const ask = (fetchStub: ProviderFetch, baseUrl: string | null = 'https://gw.acme.dev/v1') =>
			probeProviderKey({ provider: 'acme', apiKey: KEY, baseUrl, fetch: fetchStub })
		expect(await ask(provider(503).fetch)).toEqual({
			status: 'unreachable',
			detail: 'gw.acme.dev answered HTTP 503.',
		})
		expect(await ask(provider(302).fetch)).toMatchObject({ status: 'unreachable' })
		expect(
			await ask(
				provider(() => {
					throw new TypeError('fetch failed')
				}).fetch,
			),
		).toEqual({ status: 'unreachable', detail: 'gw.acme.dev did not answer.' })
		// A custom base URL with no model list is most likely the wrong path.
		expect(await ask(provider(404).fetch)).toMatchObject({ status: 'unreachable' })
		// A vendor default without a model list still answered for itself, including MiniMax with an explicit base URL.
		for (const baseUrl of [null, 'https://api.minimax.io/v1', 'https://api-us.minimax.io/v1']) {
			expect(
				await probeProviderKey({
					provider: 'minimax',
					apiKey: KEY,
					baseUrl,
					fetch: provider(404).fetch,
				}),
			).toEqual({ status: 'valid' })
		}
		// MiniMax auth refusals are still reported as invalid.
		expect(
			await probeProviderKey({
				provider: 'minimax',
				apiKey: KEY,
				baseUrl: 'https://api.minimax.io/v1',
				fetch: provider(401).fetch,
			}),
		).toMatchObject({ status: 'invalid' })
		// Rate limited: reachable, and the key was not refused.
		expect(await ask(provider(429).fetch)).toEqual({ status: 'valid' })
	})

	it('never sends the key to a base URL hare does not call', async () => {
		for (const baseUrl of [
			'http://gw.acme.dev/v1',
			'https://127.0.0.1/v1',
			'https://localhost/v1',
			'https://hare.example.com/api',
			'https://api.cloudflare.com/client/v4',
		]) {
			const p = provider(200)
			expect(
				await probeProviderKey({
					provider: 'acme',
					apiKey: KEY,
					baseUrl,
					hareHosts: ['hare.example.com'],
					fetch: p.fetch,
				}),
				baseUrl,
			).toMatchObject({ status: 'unreachable' })
			expect(p.calls, baseUrl).toHaveLength(0)
		}
	})

	it('checks only the shape of a key with no endpoint of its own, and refuses a too-short key', async () => {
		const p = provider(200)
		expect(
			await probeProviderKey({ provider: 'acme', apiKey: KEY, baseUrl: null, fetch: p.fetch }),
		).toEqual({ status: 'valid' })
		expect(
			await probeProviderKey({
				provider: 'openai',
				apiKey: 'short',
				baseUrl: null,
				fetch: p.fetch,
			}),
		).toMatchObject({ status: 'invalid' })
		expect(p.calls).toHaveLength(0)
	})
})

const UNIFIED = 'https://gateway.ai.cloudflare.com/v1/acct/gw/compat'
const TOKEN = 'cf-gateway-token-123456'

describe('a Cloudflare AI Gateway', () => {
	it('is tested with its token in its own header, with or without a provider key', async () => {
		for (const apiKey of [null, KEY]) {
			const p = provider(200)
			expect(
				await probeProviderKey({
					provider: 'cfgateway',
					apiKey,
					gatewayToken: TOKEN,
					baseUrl: UNIFIED,
					fetch: p.fetch,
				}),
			).toEqual({ status: 'valid' })
			expect(p.calls[0].url).toBe(`${UNIFIED}/models`)
			expect(p.calls[0].headers['cf-aig-authorization']).toBe(`Bearer ${TOKEN}`)
			expect(p.calls[0].headers.authorization).toBe(apiKey ? `Bearer ${KEY}` : undefined)
		}
	})

	it('never has its token sent to another host, or repeated in a verdict', async () => {
		const elsewhere = provider(200)
		await probeProviderKey({
			provider: 'acme',
			apiKey: KEY,
			gatewayToken: TOKEN,
			baseUrl: 'https://gw.acme.dev/v1',
			fetch: elsewhere.fetch,
		})
		expect(JSON.stringify(elsewhere.calls)).not.toContain(TOKEN)
		const verdict = await probeProviderKey({
			provider: 'cfgateway',
			apiKey: null,
			gatewayToken: TOKEN,
			baseUrl: UNIFIED,
			fetch: provider(401).fetch,
		})
		expect(verdict).toMatchObject({ status: 'invalid' })
		expect(JSON.stringify(verdict)).not.toContain(TOKEN)
	})
})

describe('listProviderModels', () => {
	const list = (options: {
		body?: unknown
		status?: number
		provider?: string
		baseUrl?: string | null
	}) => {
		const p = provider(() => Response.json(options.body ?? {}, { status: options.status ?? 200 }))
		return listProviderModels({
			provider: options.provider ?? 'cfgateway',
			apiKey: null,
			gatewayToken: TOKEN,
			baseUrl: options.baseUrl === undefined ? UNIFIED : options.baseUrl,
			fetch: p.fetch,
		}).then((result) => ({ ...result, url: p.calls[0]?.url }))
	}

	it('names a gateway’s models as an agent selects them, and drops ids no agent can', async () => {
		const result = await list({
			body: {
				data: [
					{ id: 'openai/some-model' },
					{ id: 'workers-ai/@cf/meta/some-model' },
					{ id: 'openai/some-model' },
					{ id: 'not a model' },
					{ id: 7 },
					null,
				],
			},
		})
		expect(result).toEqual({
			url: `${UNIFIED}/models`,
			detail: null,
			models: [
				{ id: 'cfgateway/openai/some-model', label: 'openai/some-model' },
				{
					id: 'cfgateway/workers-ai/@cf/meta/some-model',
					label: 'workers-ai/@cf/meta/some-model',
				},
			],
		})
	})

	it('reads a vendor’s own list format', async () => {
		const google = await list({
			provider: 'google',
			baseUrl: null,
			body: {
				models: [
					{
						name: 'models/chatty',
						displayName: 'Chatty',
						supportedGenerationMethods: ['generateContent'],
					},
					{ name: 'models/embedder', supportedGenerationMethods: ['embedContent'] },
				],
			},
		})
		expect(google.models).toEqual([{ id: 'google/chatty', label: 'Chatty' }])
		expect(google.url).toContain('pageSize=1000')
		const anthropic = await list({
			provider: 'anthropic',
			baseUrl: null,
			body: { data: [{ id: 'writer-1', display_name: 'Writer 1' }] },
		})
		expect(anthropic.models).toEqual([{ id: 'anthropic/writer-1', label: 'Writer 1' }])
	})

	it('keeps a model whose optional fields are null or blank', async () => {
		const result = await list({
			body: {
				models: null,
				data: [
					{ id: 'acme/one', name: null, display_name: null, supportedGenerationMethods: null },
					{ id: 'acme/two', display_name: '' },
				],
			},
		})
		expect(result.models).toEqual([
			{ id: 'cfgateway/acme/one', label: 'acme/one' },
			{ id: 'cfgateway/acme/two', label: 'acme/two' },
		])
	})

	it('returns no models and says why when there is no list to read', async () => {
		expect(await list({ status: 404 })).toMatchObject({
			models: [],
			detail: 'gateway.ai.cloudflare.com did not list its models (HTTP 404).',
		})
		expect((await list({ body: { ok: true } })).detail).toMatch(/did not list any models/)
		expect((await list({ provider: 'acme', baseUrl: null })).detail).toMatch(/no model list/)
		expect(await list({ baseUrl: 'https://127.0.0.1/v1' })).toMatchObject({
			models: [],
			url: undefined,
		})
		const down = await listProviderModels({
			provider: 'openai',
			apiKey: KEY,
			baseUrl: null,
			fetch: () => Promise.reject(new TypeError('down')),
		})
		expect(down).toEqual({ models: [], detail: 'api.openai.com did not answer.' })
	})

	it('falls back to curated MiniMax chat models when /v1/models returns 404 or empty, without masking auth errors', async () => {
		const on404 = await list({ provider: 'minimax', baseUrl: null, status: 404 })
		expect(on404.detail).toBeNull()
		expect(on404.models.map((m) => m.id)).toContain('minimax/MiniMax-M4')
		expect(on404.models.map((m) => m.id)).toContain('minimax/MiniMax-M2.5')

		const onEmpty = await list({
			provider: 'minimax',
			baseUrl: 'https://api-us.minimax.io/v1',
			body: { data: [] },
		})
		expect(onEmpty.detail).toBeNull()
		expect(onEmpty.models.map((m) => m.id)).toContain('minimax/MiniMax-M4')

		const onLive = await list({
			provider: 'minimax',
			baseUrl: null,
			body: { data: [{ id: 'MiniMax-M5' }] },
		})
		expect(onLive.detail).toBeNull()
		expect(onLive.models).toEqual([{ id: 'minimax/MiniMax-M5', label: 'MiniMax-M5' }])

		const on401 = await list({ provider: 'minimax', baseUrl: null, status: 401 })
		expect(on401.models).toEqual([])
		expect(on401.detail).toContain('HTTP 401')
	})
})
