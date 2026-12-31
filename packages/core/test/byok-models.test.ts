import * as data from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { byokProvidersForOrg } from '../src/byok-models'

describe('byokProvidersForOrg', () => {
	it('maps org provider keys into ByokProviders via byokProvidersOf', async () => {
		const spy = vi.spyOn(data, 'listOrgProviderKeys').mockResolvedValueOnce([
			{
				id: 'k-1',
				organizationId: 'org-1',
				provider: 'anthropic',
				last4: '1234',
				gatewayId: null,
				baseUrl: null,
				status: 'active',
				verifiedAt: null,
				rotatedAt: null,
				createdBy: null,
				createdAt: new Date(1_700_000_000_000),
				updatedAt: new Date(1_700_000_000_000),
			},
			{
				id: 'k-2',
				organizationId: 'org-1',
				provider: 'openai',
				last4: '5678',
				gatewayId: 'gw',
				baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/gw/compat',
				status: 'active',
				verifiedAt: null,
				rotatedAt: null,
				createdBy: null,
				createdAt: new Date(1_700_000_000_000),
				updatedAt: new Date(1_700_000_000_000),
			},
			{
				id: 'k-3',
				organizationId: 'org-1',
				provider: 'google',
				last4: '9012',
				gatewayId: null,
				baseUrl: null,
				status: 'revoked',
				verifiedAt: null,
				rotatedAt: null,
				createdBy: null,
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
