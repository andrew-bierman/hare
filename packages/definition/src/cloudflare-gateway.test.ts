import { describe, expect, it } from 'vitest'
import {
	byokApiStyle,
	cloudflareAccountIdProblem,
	cloudflareGatewayBaseUrl,
	cloudflareGatewayHeaders,
	cloudflareGatewayIdProblem,
	isModelId,
	parseCloudflareGatewayUrl,
} from './index'

const accountId = '0123456789abcdef0123456789abcdef'
const unified = cloudflareGatewayBaseUrl({ accountId, gatewayId: 'my-gateway' })

describe('Cloudflare AI Gateway URLs', () => {
	it('builds the unified endpoint and reads it back', () => {
		expect(unified).toBe(`https://gateway.ai.cloudflare.com/v1/${accountId}/my-gateway/compat`)
		expect(parseCloudflareGatewayUrl(unified)).toEqual({
			accountId,
			gatewayId: 'my-gateway',
			unified: true,
		})
	})

	it('tells one provider’s own path from the unified endpoint, and a gateway from anything else', () => {
		expect(parseCloudflareGatewayUrl(unified.replace('compat', 'openai'))?.unified).toBe(false)
		expect(parseCloudflareGatewayUrl(`${unified}/`)?.unified).toBe(true)
		for (const url of [
			null,
			'',
			'not a url',
			'https://openrouter.ai/api/v1',
			unified.replace('https', 'http'),
			unified.replace('.com', '.com.evil.example'),
			'https://gateway.ai.cloudflare.com/v1/',
		])
			expect(parseCloudflareGatewayUrl(url), String(url)).toBeNull()
	})

	it('checks the IDs a URL is built from', () => {
		expect(cloudflareAccountIdProblem(accountId)).toBeNull()
		expect(cloudflareAccountIdProblem('')).toMatch(/Enter/)
		expect(cloudflareAccountIdProblem(`${accountId}/x`)).toMatch(/32/)
		expect(cloudflareGatewayIdProblem('default')).toBeNull()
		expect(cloudflareGatewayIdProblem('a/../b')).toMatch(/letters/)
	})

	it('sends a gateway token to Cloudflare only', () => {
		expect(cloudflareGatewayHeaders({ baseUrl: unified, gatewayToken: 'token' })).toEqual({
			'cf-aig-authorization': 'Bearer token',
		})
		expect(cloudflareGatewayHeaders({ baseUrl: unified })).toEqual({})
		expect(
			cloudflareGatewayHeaders({ baseUrl: 'https://gw.acme.dev/v1', gatewayToken: 'token' }),
		).toEqual({})
	})

	it('speaks the OpenAI API on the unified endpoint, whatever name it is saved under', () => {
		for (const provider of ['cfgateway', 'anthropic', 'google'])
			expect(byokApiStyle({ provider, baseUrl: unified })).toBe('openai-compatible')
	})

	it('accepts a Workers AI model behind a gateway as a model id', () => {
		expect(isModelId('cfgateway/workers-ai/@cf/meta/some-model')).toBe(true)
		expect(isModelId('cfgateway/openai/some-model')).toBe(true)
		expect(isModelId('cfgateway/@cf')).toBe(false)
		expect(isModelId('cfgateway/workers-ai/@evil/meta/some-model')).toBe(false)
	})
})
