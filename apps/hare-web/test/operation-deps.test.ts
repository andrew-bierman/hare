import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createOrRotateWebhookEndpointOp, invoke, type Principal } from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildOperationDeps } from '../src/lib/operation-deps.server'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('buildOperationDeps (shared REST/MCP context)', () => {
	it('exposes every field both transports rely on, including the webhook KEK', () => {
		const deps = buildOperationDeps({ request: new Request(`${BASE}/mcp`) })
		// Regression guard: MCP previously built its own deps and omitted
		// webhookKek/signConnectToken, so webhook creation failed via /mcp.
		expect(Object.keys(deps).sort()).toEqual([
			'ai',
			'background',
			'byokKek',
			'db',
			'getOpenApiSpec',
			'hareHosts',
			'launched',
			'mcpSecretKek',
			'mode',
			'readMcpConnections',
			'runAgent',
			'signConnectToken',
			'signInConfig',
			'vapidPublicKey',
			'webhookBaseUrl',
			'webhookKek',
			'workflows',
		])
		expect(deps.webhookKek).toBeTruthy()
		expect(deps.webhookKek).toBe(env.WEBHOOK_KEK)
		expect(deps.mcpSecretKek).toBe(env.MCP_SECRET_KEK)
		expect(deps.byokKek).toBe(env.BYOK_KEK)
		expect(typeof deps.runAgent).toBe('function')
		expect(typeof deps.readMcpConnections).toBe('function')
		expect(typeof deps.signConnectToken).toBe('function')
		expect(deps.signInConfig).toBeDefined()
		expect(deps.hareHosts).toContain('https://hare.test')
		// The KEK is a secret: it must never leak through the non-secret sign-in config.
		expect(JSON.stringify(deps.signInConfig)).not.toContain(env.WEBHOOK_KEK ?? '')
	})

	it('keeps the same key set regardless of the request host', () => {
		const a = buildOperationDeps({ request: new Request(`${BASE}/mcp`) })
		const b = buildOperationDeps({ request: new Request('https://other.example/mcp') })
		expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort())
		expect(b.hareHosts).toContain('other.example')
		expect(a.hareHosts).not.toContain('other.example')
	})

	it('lets the webhook op see the KEK through the shared deps', async () => {
		const id = crypto.randomUUID().slice(0, 8)
		const userId = `u_${id}`
		const orgId = `org_${id}`
		const agentId = `agent_${id}`
		const now = new Date()
		await db.insert(user).values({
			id: userId,
			name: 'Deps Test',
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		})
		await db
			.insert(organization)
			.values({ id: orgId, name: 'Deps Org', slug: `deps-${id}`, createdAt: now })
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
			name: 'Deps Agent',
			templateId: 'assistant',
			templateVersion: 1,
			status: 'active',
			createdBy: userId,
			createdAt: now,
		})

		const deps = buildOperationDeps({ request: new Request(`${BASE}/mcp`) })
		const principal: Principal = {
			user: { id: userId, name: 'Deps Test', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}
		const result = await invoke(
			createOrRotateWebhookEndpointOp,
			deps,
			principal,
			{ agentId },
			orgId,
		)
		expect(result.configured).toBe(true)
		expect(typeof result.secret).toBe('string')
		expect(result.secret.length).toBeGreaterThan(0)
	})
})
