// Requests that name something unusable are refused with a reason: an organization that does not exist, and a
// key rotation that would leave the organization's own provider with no endpoint.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { ledgerEntries, orgBilling } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)
const api = createApi({
	db,
	byokKek: btoa('0123456789abcdef0123456789abcdef'),
	principal: async () => ({
		user: { id: 'u1', name: 'Owner', email: 'u1@example.test', image: null },
		isPlatformAdmin: async () => true,
	}),
})

async function call(method: string, path: string, body: Record<string, unknown>) {
	const res = await api.handle(
		new Request(`https://hare.test/api/v1${path}`, {
			method,
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	)
	return { status: res.status, body: await res.json() }
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const createdAt = new Date()
	await db.insert(user).values({ id: 'u1', name: 'Owner', email: 'u1@example.test' })
	await db.insert(organization).values({ id: 'o1', name: 'Org', slug: 'o1', createdAt })
	await db
		.insert(member)
		.values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner', createdAt })
})

describe('platform admin operations', () => {
	it.each([
		['POST', 'grant', { amountUsd: '5' }],
		['PATCH', 'caps', { dailyCapUsd: '5', markupBps: 10_000 }],
		['PATCH', 'status', { suspended: true }],
		['PATCH', 'voice', { enabled: false }],
	])('%s %s answers 404 for an organization that does not exist', async (method, path, body) => {
		expect(await call(method, `/admin/orgs/nope/${path}`, body)).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'No such organization.' },
		})
		expect(await db.select().from(orgBilling).where(eq(orgBilling.organizationId, 'nope'))).toEqual(
			[],
		)
		expect(
			await db.select().from(ledgerEntries).where(eq(ledgerEntries.organizationId, 'nope')),
		).toEqual([])
		expect((await call(method, `/admin/orgs/o1/${path}`, body)).status).toBe(200)
	})
})

describe('rotating a provider key', () => {
	it('refuses to clear the only endpoint of the organization’s own provider', async () => {
		const path = '/orgs/o1/provider-keys/acme'
		const baseUrl = 'https://gw.acme.dev/v1'
		expect((await call('PUT', path, { apiKey: 'acme-key-1111', baseUrl })).status).toBe(200)

		const cleared = await call('POST', `${path}/rotate`, { apiKey: 'acme-key-2222', baseUrl: null })
		expect(cleared).toMatchObject({
			status: 400,
			body: { message: expect.stringContaining('needs a base URL') },
		})

		const kept = await call('POST', `${path}/rotate`, { apiKey: 'acme-key-3333' })
		expect(kept).toMatchObject({ status: 200, body: { last4: '3333', baseUrl } })
	})

	it('lets a vendor go back to its default endpoint', async () => {
		const path = '/orgs/o1/provider-keys/openai'
		await call('PUT', path, { apiKey: 'sk-key-1111', baseUrl: 'https://gw.acme.dev/v1' })
		expect(
			await call('POST', `${path}/rotate`, { apiKey: 'sk-key-2222', baseUrl: null }),
		).toMatchObject({ status: 200, body: { last4: '2222', baseUrl: null } })
	})
})
