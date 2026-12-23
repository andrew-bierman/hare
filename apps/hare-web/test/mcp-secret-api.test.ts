import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createApi, type Principal } from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { beforeAll, describe, expect, it } from 'vitest'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function randomKek() {
	return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
}

async function seedFixture() {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u_${id}`
	const orgId = `org_${id}`
	const agentId = `agent_${id}`
	const now = new Date()
	await db.insert(user).values({
		id: userId,
		name: 'Secret Route Test',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(organization).values({
		id: orgId,
		name: `Secret Route Org ${id}`,
		slug: `secret-route-${id}`,
		createdAt: now,
	})
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: orgId,
		userId,
		role: 'owner',
		createdAt: now,
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Secret Route Agent',
		templateId: 'assistant',
		templateVersion: 1,
		status: 'active',
		createdBy: userId,
		createdAt: now,
	})
	const principal: Principal = {
		user: { id: userId, name: 'Secret Route Test', email: `${userId}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
	return { orgId, agentId, principal }
}

describe('MCP server secret HTTP routes', () => {
	it('publishes all three operations in OpenAPI with matching method and path', async () => {
		const res = await exports.default.fetch(`${BASE}/api/v1/openapi/json`)
		expect(res.status).toBe(200)
		const doc = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()
		const path = '/api/v1/orgs/{orgId}/agents/{agentId}/mcp-servers/{serverName}/secret'
		expect(doc.paths[path]?.get?.operationId).toBe('getMcpServerSecretStatus')
		expect(doc.paths[path]?.put?.operationId).toBe('setMcpServerSecret')
		expect(doc.paths[path]?.delete?.operationId).toBe('clearMcpServerSecret')
	})

	it('wires orgId, agentId, and serverName through GET, PUT, and DELETE', async () => {
		const fx = await seedFixture()
		const api = createApi({
			db,
			webhookKek: randomKek(),
			principal: async () => fx.principal,
		})
		const url = `${BASE}/api/v1/orgs/${fx.orgId}/agents/${fx.agentId}/mcp-servers/github/secret`

		const initial = await api.handle(new Request(url))
		expect(initial.status).toBe(200)
		expect(await initial.json()).toEqual({
			configured: false,
			headerName: null,
			updatedAt: null,
		})

		const set = await api.handle(
			new Request(url, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					agentId: fx.agentId,
					serverName: 'github',
					headerName: 'Authorization',
					secret: 'Bearer route-secret',
				}),
			}),
		)
		expect(set.status).toBe(200)
		expect(await set.json()).toMatchObject({
			configured: true,
			headerName: 'Authorization',
		})

		const status = await api.handle(new Request(url))
		expect(status.status).toBe(200)
		expect(await status.json()).toMatchObject({
			configured: true,
			headerName: 'Authorization',
		})

		const cleared = await api.handle(new Request(url, { method: 'DELETE' }))
		expect(cleared.status).toBe(200)
		expect(await cleared.json()).toEqual({
			configured: false,
			headerName: null,
			updatedAt: null,
		})
	})
})
