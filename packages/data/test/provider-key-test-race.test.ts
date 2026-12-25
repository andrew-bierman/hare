// A provider check can take seconds; the key it was about may be replaced or revoked before it answers.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import {
	addOrgProviderKey,
	createDb,
	getOrgProviderKey,
	revokeOrgProviderKey,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '../src'
import { organization } from '../src/auth-schema'

const db = createDb(env.DB)
const target = {
	organizationId: 'org-race',
	provider: 'openai',
	kek: btoa('0123456789abcdef0123456789abcdef'),
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	await db
		.insert(organization)
		.values({ id: 'org-race', name: 'Org', slug: 'org-race', createdAt: new Date() })
})

it('should not mark a key verified when it replaced the one being tested', async () => {
	await addOrgProviderKey(db, { ...target, plaintext: 'sk-good-key-1111' })
	const result = await testOrgProviderKey(db, {
		...target,
		validate: async () => {
			await rotateOrgProviderKey(db, { ...target, plaintext: 'sk-typo-key-2222' })
			return { status: 'valid' }
		},
	})
	expect(result).toMatchObject({ ok: false, reason: 'unreachable' })
	expect(await getOrgProviderKey(db, target)).toMatchObject({ last4: '2222', verifiedAt: null })
})

it('should not mark a key verified when it was revoked during the test', async () => {
	await addOrgProviderKey(db, { ...target, plaintext: 'sk-good-key-1111' })
	await testOrgProviderKey(db, {
		...target,
		validate: async () => {
			await revokeOrgProviderKey(db, target)
			return { status: 'valid' }
		},
	})
	expect(await getOrgProviderKey(db, target)).toMatchObject({ status: 'revoked', verifiedAt: null })
})
