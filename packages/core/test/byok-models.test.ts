import * as data from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { ByokModelOptionOutput, byokOptions, byokProvidersForOrg } from '../src/byok-models'

describe('byokOptions', () => {
	it('marks models for activeProviders with hasKey=true and validates against ByokModelOptionOutput', () => {
		const result = byokOptions(new Set(['anthropic', 'openai']))

		expect(result.chat.length).toBeGreaterThan(0)
		expect(result.tts.length).toBeGreaterThan(0)
		expect(result.stt.length).toBeGreaterThan(0)
		expect(result.live.length).toBeGreaterThan(0)

		for (const list of [result.chat, result.tts, result.stt, result.live]) {
			for (const item of list) {
				expect(ByokModelOptionOutput.safeParse(item).success).toBe(true)
			}
		}

		const anthropicChat = result.chat.filter((m) => m.provider === 'anthropic')
		const googleChat = result.chat.filter((m) => m.provider === 'google')
		expect(anthropicChat.length).toBeGreaterThan(0)
		expect(anthropicChat.every((m) => m.hasKey)).toBe(true)
		expect(googleChat.length).toBeGreaterThan(0)
		expect(googleChat.every((m) => !m.hasKey)).toBe(true)
	})
})

describe('byokProvidersForOrg', () => {
	it('maps org provider keys into ByokProviders via byokProvidersOf', async () => {
		const spy = vi.spyOn(data, 'listOrgProviderKeys').mockResolvedValueOnce([
			{
				id: 'k-1',
				provider: 'anthropic',
				label: 'Anthropic',
				baseUrl: null,
				status: 'active',
				lastVerifiedAt: null,
				lastError: null,
				createdAt: new Date(1_700_000_000_000),
				updatedAt: new Date(1_700_000_000_000),
			},
			{
				id: 'k-2',
				provider: 'openai',
				label: 'OpenAI',
				baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/gw/compat',
				status: 'active',
				lastVerifiedAt: null,
				lastError: null,
				createdAt: new Date(1_700_000_000_000),
				updatedAt: new Date(1_700_000_000_000),
			},
			{
				id: 'k-3',
				provider: 'google',
				label: 'Google',
				baseUrl: null,
				status: 'invalid',
				lastVerifiedAt: null,
				lastError: '401',
				createdAt: new Date(1_700_000_000_000),
				updatedAt: new Date(1_700_000_000_000),
			},
		])

		try {
			const fakeDb = {} as data.Db
			const providers = await byokProvidersForOrg(fakeDb, 'org-1')
			expect(spy).toHaveBeenCalledWith(fakeDb, { organizationId: 'org-1' })
			expect(providers.activeProviders).toEqual(new Set(['anthropic', 'openai']))
			expect(providers.unifiedGateways).toEqual(new Set(['openai']))
		} finally {
			spy.mockRestore()
		}
	})
})
