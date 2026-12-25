import { describe, expect, it } from 'vitest'
import { BYOK_DEFAULT_BASE_URLS, type ProviderFetch, probeProviderKey } from '../src/byok-probe'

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
		// A vendor default without a model list still answered for itself.
		expect(
			await probeProviderKey({
				provider: 'minimax',
				apiKey: KEY,
				baseUrl: null,
				fetch: provider(404).fetch,
			}),
		).toEqual({ status: 'valid' })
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
