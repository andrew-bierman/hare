import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb, getProviderKey, listProviderKeys, revokeProviderKey, upsertProviderKey } from '../src'
import { organization } from '../src/auth-schema'
import { providerKeys } from '../src/schema'

const db = createDb(env.DB)

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('provider keys', () => {
	it('stores one masked key per org/provider and never returns plaintext', async () => {
		const orgId = `org-${crypto.randomUUID()}`
		await db.insert(organization).values({ id: orgId, name: 'O', slug: orgId, createdAt: new Date() })
		const saved = await upsertProviderKey(db, {
			id: `pk-${crypto.randomUUID()}`,
			organizationId: orgId,
			provider: 'anthropic',
			ciphertext: 'ciphertext',
			iv: 'iv',
			last4: '5678',
		})
		expect(saved).toMatchObject({ provider: 'anthropic', last4: '5678', status: 'active' })
		expect('ciphertext' in saved).toBe(false)
		expect('iv' in saved).toBe(false)

		const listed = await listProviderKeys(db, orgId)
		expect(listed).toHaveLength(1)
		expect(listed[0]).not.toHaveProperty('ciphertext')

		const fetched = await getProviderKey(db, { organizationId: orgId, provider: 'anthropic' })
		expect(fetched?.ciphertext).toBe('ciphertext')

		// Cross-org isolation: another org sees nothing.
		const otherOrgId = `org-${crypto.randomUUID()}`
		await db.insert(organization).values({ id: otherOrgId, name: 'P', slug: otherOrgId, createdAt: new Date() })
		expect(await listProviderKeys(db, otherOrgId)).toEqual([])
		expect(await getProviderKey(db, { organizationId: otherOrgId, provider: 'anthropic' })).toBeNull()

		expect(await revokeProviderKey(db, { organizationId: orgId, provider: 'anthropic' })).toBe(true)
		const after = await listProviderKeys(db, orgId)
		expect(after[0]?.status).toBe('revoked')
	})
})
