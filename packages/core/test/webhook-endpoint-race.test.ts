// Two admins (or one double request) creating an agent's webhook endpoint at once, over the HTTP API and real D1.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, getWebhookEndpoint } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { decryptWebhookSecret, webhookSecretAad } from '@hare/kit'
import { beforeAll, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)
const KEK = btoa('0123456789abcdef0123456789abcdef')

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

it('should let one of two simultaneous creates win and tell the other to retry', async () => {
	const now = new Date()
	await db.insert(user).values({ id: 'u1', name: 'Owner', email: 'u1@example.test' })
	await db.insert(organization).values({ id: 'o1', name: 'Org', slug: 'o1', createdAt: now })
	await db
		.insert(member)
		.values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner', createdAt: now })
	await db
		.insert(agents)
		.values({ id: 'a1', organizationId: 'o1', name: 'Agent', templateId: 'assistant' })
	const api = createApi({
		db,
		mode: 'hosted',
		webhookKek: KEK,
		principal: async () => ({
			user: { id: 'u1', name: 'Owner', email: 'u1@example.test', image: null },
			isPlatformAdmin: async () => false,
		}),
	})
	const create = async () => {
		const res = await api.handle(
			new Request('https://hare.test/api/v1/orgs/o1/agents/a1/webhook', { method: 'POST' }),
		)
		return { status: res.status, body: (await res.json()) as { secret?: string; error?: string } }
	}

	const results = await Promise.all([create(), create(), create()])

	const created = results.filter((r) => r.status === 200)
	const refused = results.filter((r) => r.status !== 200)
	expect(created).toHaveLength(1)
	for (const r of refused) expect(r).toMatchObject({ status: 409, body: { error: 'CONFLICT' } })
	// The one secret handed out is the one the endpoint verifies with.
	const row = await getWebhookEndpoint(db, 'a1')
	expect(
		await decryptWebhookSecret({
			kek: KEK,
			ciphertext: row!.secretCiphertext,
			iv: row!.secretIv,
			aad: webhookSecretAad({ organizationId: 'o1', agentId: 'a1', endpointId: row!.id }),
		}),
	).toBe(created[0]?.body.secret)
})
