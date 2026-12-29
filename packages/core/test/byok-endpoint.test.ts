import { describe, expect, it, vi } from 'vitest'
import { modelsEndpoint, type ProviderFetch } from '../src/byok-endpoint'

describe('modelsEndpoint', () => {
	it('returns none for unknown providers without a custom baseUrl', () => {
		expect(
			modelsEndpoint({
				provider: 'custom-unknown',
				apiKey: 'sk-test',
				baseUrl: null,
			}),
		).toEqual({ status: 'none' })
	})

	it('refuses private/localhost custom baseUrls and hareHosts', () => {
		expect(
			modelsEndpoint({
				provider: 'openai',
				apiKey: 'sk-test',
				baseUrl: 'http://127.0.0.1:8080/v1',
			}),
		).toEqual({ status: 'refused' })

		expect(
			modelsEndpoint({
				provider: 'openai',
				apiKey: 'sk-test',
				baseUrl: 'https://api.hare.example/v1',
				hareHosts: ['api.hare.example'],
			}),
		).toEqual({ status: 'refused' })
	})

	it('uses vendor-specific credential headers, pagination params, and manual redirects', async () => {
		const calls: Array<{ url: string; headers: Record<string, string>; redirect: string }> = []
		const mockFetch: ProviderFetch = vi.fn(async (url, init) => {
			calls.push({ url, headers: init.headers, redirect: init.redirect })
			return new Response('{}', { status: 200 })
		})

		const anthropic = modelsEndpoint({
			provider: 'anthropic',
			apiKey: 'sk-ant-123',
			baseUrl: null,
			fullPage: true,
			fetch: mockFetch,
		})
		expect(anthropic.status).toBe('ok')
		if (anthropic.status === 'ok') {
			expect(anthropic.host).toBe('api.anthropic.com')
			expect(anthropic.style).toBe('anthropic')
			await anthropic.send()
		}

		const google = modelsEndpoint({
			provider: 'google',
			apiKey: 'AIza-test',
			baseUrl: null,
			fullPage: true,
			fetch: mockFetch,
		})
		expect(google.status).toBe('ok')
		if (google.status === 'ok') {
			expect(google.host).toBe('generativelanguage.googleapis.com')
			expect(google.style).toBe('google')
			await google.send()
		}

		const gateway = modelsEndpoint({
			provider: 'openai',
			apiKey: 'sk-openai',
			gatewayToken: 'cf-gw-tok',
			baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/gw/openai/',
			fetch: mockFetch,
		})
		expect(gateway.status).toBe('ok')
		if (gateway.status === 'ok') {
			expect(gateway.host).toBe('gateway.ai.cloudflare.com')
			await gateway.send()
		}

		expect(calls).toHaveLength(3)
		expect(calls[0]).toMatchObject({
			url: 'https://api.anthropic.com/v1/models?limit=1000',
			redirect: 'manual',
			headers: {
				accept: 'application/json',
				'anthropic-version': '2023-06-01',
				'x-api-key': 'sk-ant-123',
			},
		})
		expect(calls[1]).toMatchObject({
			url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
			redirect: 'manual',
			headers: {
				accept: 'application/json',
				'x-goog-api-key': 'AIza-test',
			},
		})
		expect(calls[2]).toMatchObject({
			url: 'https://gateway.ai.cloudflare.com/v1/acc/gw/openai/models',
			redirect: 'manual',
			headers: {
				accept: 'application/json',
				authorization: 'Bearer sk-openai',
				'cf-aig-authorization': 'Bearer cf-gw-tok',
			},
		})
	})
})
