import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	clearMcpServerSecret,
	createDb,
	getMcpServerSecrets,
	getMcpServerSecretStatus,
	setMcpServerSecret,
} from '../src'
import { organization } from '../src/auth-schema'
import { agentMcpServerSecrets, agents } from '../src/schema'

const db = createDb(env.DB)

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

async function newOrgAndAgent() {
	const suffix = crypto.randomUUID()
	const orgId = `org-${suffix}`
	const agentId = `agent-${suffix}`
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() })
	await db
		.insert(agents)
		.values({ id: agentId, organizationId: orgId, name: 'Agent', templateId: 'assistant' })
	return { orgId, agentId }
}

const rowsFor = (agentId: string, serverName?: string) =>
	db
		.select()
		.from(agentMcpServerSecrets)
		.where(
			serverName
				? and(
						eq(agentMcpServerSecrets.agentId, agentId),
						eq(agentMcpServerSecrets.serverName, serverName),
					)
				: eq(agentMcpServerSecrets.agentId, agentId),
		)

describe('agent_mcp_server_secrets data helpers', () => {
	it('stores, upserts, and retrieves status keyed by (agentId, serverName) without exposing ciphertext', async () => {
		const { orgId, agentId } = await newOrgAndAgent()
		const firstAt = new Date('2026-12-23T10:00:00.000Z')
		const secondAt = new Date('2026-12-23T11:00:00.000Z')

		const set = await setMcpServerSecret(db, {
			agentId,
			serverName: 'github',
			organizationId: orgId,
			headerName: 'Authorization',
			ciphertext: 'Y2lwaGVydGV4dC0x',
			iv: 'aXYtMQ==',
			now: firstAt,
		})
		expect(set).toEqual({ configured: true, headerName: 'Authorization', updatedAt: firstAt })

		const status = await getMcpServerSecretStatus(db, { agentId, serverName: 'github' })
		expect(status).toEqual({
			configured: true,
			headerName: 'Authorization',
			updatedAt: firstAt,
		})
		expect(Object.keys(status).sort()).toEqual(['configured', 'headerName', 'updatedAt'])

		const [stored] = await rowsFor(agentId, 'github')
		expect(stored).toMatchObject({
			agentId,
			serverName: 'github',
			organizationId: orgId,
			headerName: 'Authorization',
			ciphertext: 'Y2lwaGVydGV4dC0x',
			iv: 'aXYtMQ==',
			createdAt: firstAt,
			updatedAt: firstAt,
		})

		// Same agent, different server: independent key.
		await setMcpServerSecret(db, {
			agentId,
			serverName: 'linear',
			organizationId: orgId,
			headerName: 'X-Api-Key',
			ciphertext: 'Y2lwaGVydGV4dC0y',
			iv: 'aXYtMg==',
			now: firstAt,
		})

		// Upsert updates header + envelope and preserves createdAt.
		const updated = await setMcpServerSecret(db, {
			agentId,
			serverName: 'github',
			organizationId: orgId,
			headerName: 'X-GitHub-Token',
			ciphertext: 'Y2lwaGVydGV4dC0z',
			iv: 'aXYtMw==',
			now: secondAt,
		})
		expect(updated).toEqual({
			configured: true,
			headerName: 'X-GitHub-Token',
			updatedAt: secondAt,
		})
		expect(await rowsFor(agentId)).toHaveLength(2)
		const [upserted] = await rowsFor(agentId, 'github')
		expect(upserted).toMatchObject({
			headerName: 'X-GitHub-Token',
			ciphertext: 'Y2lwaGVydGV4dC0z',
			iv: 'aXYtMw==',
			createdAt: firstAt,
			updatedAt: secondAt,
		})
	})

	it('clears only the requested (agentId, serverName)', async () => {
		const { orgId, agentId } = await newOrgAndAgent()
		for (const serverName of ['github', 'linear']) {
			await setMcpServerSecret(db, {
				agentId,
				serverName,
				organizationId: orgId,
				headerName: 'Authorization',
				ciphertext: 'Y2lwaGVydGV4dA==',
				iv: 'aXY=',
			})
		}

		expect(await clearMcpServerSecret(db, { agentId, serverName: 'github' })).toBe(true)
		expect(await clearMcpServerSecret(db, { agentId, serverName: 'github' })).toBe(false)
		expect(await getMcpServerSecretStatus(db, { agentId, serverName: 'github' })).toEqual({
			configured: false,
			headerName: null,
			updatedAt: null,
		})
		expect(await getMcpServerSecretStatus(db, { agentId, serverName: 'linear' })).toMatchObject({
			configured: true,
			headerName: 'Authorization',
		})
	})

	it('cascades deletes from agents', async () => {
		const { orgId, agentId } = await newOrgAndAgent()
		await setMcpServerSecret(db, {
			agentId,
			serverName: 'github',
			organizationId: orgId,
			headerName: 'Authorization',
			ciphertext: 'Y2lwaGVydGV4dA==',
			iv: 'aXY=',
		})
		expect(await rowsFor(agentId)).toHaveLength(1)

		await db.delete(agents).where(eq(agents.id, agentId))
		expect(await rowsFor(agentId)).toHaveLength(0)
	})

	it('cascades deletes from organizations', async () => {
		const { orgId, agentId } = await newOrgAndAgent()
		await setMcpServerSecret(db, {
			agentId,
			serverName: 'github',
			organizationId: orgId,
			headerName: 'Authorization',
			ciphertext: 'Y2lwaGVydGV4dA==',
			iv: 'aXY=',
		})
		expect(await rowsFor(agentId)).toHaveLength(1)

		await db.delete(organization).where(eq(organization.id, orgId))
		expect(await rowsFor(agentId)).toHaveLength(0)
		expect(await db.select().from(agents).where(eq(agents.id, agentId))).toHaveLength(0)
	})

	it('batch-loads secrets by serverNames via getMcpServerSecrets', async () => {
		const { orgId, agentId } = await newOrgAndAgent()
		await setMcpServerSecret(db, {
			agentId,
			serverName: 'github',
			organizationId: orgId,
			headerName: 'Authorization',
			ciphertext: 'Y2lwaGVydGV4dC0x',
			iv: 'aXYtMQ==',
		})
		await setMcpServerSecret(db, {
			agentId,
			serverName: 'linear',
			organizationId: orgId,
			headerName: 'X-Api-Key',
			ciphertext: 'Y2lwaGVydGV4dC0y',
			iv: 'aXYtMg==',
		})

		expect((await getMcpServerSecrets(db, { agentId, serverNames: [] })).size).toBe(0)

		const batch = await getMcpServerSecrets(db, {
			agentId,
			serverNames: ['github', 'linear', 'github', 'missing'],
		})
		expect(batch.size).toBe(2)
		expect(batch.get('github')).toMatchObject({
			organizationId: orgId,
			headerName: 'Authorization',
			ciphertext: 'Y2lwaGVydGV4dC0x',
			iv: 'aXYtMQ==',
		})
		expect(batch.get('linear')).toMatchObject({
			organizationId: orgId,
			headerName: 'X-Api-Key',
			ciphertext: 'Y2lwaGVydGV4dC0y',
			iv: 'aXYtMg==',
		})
		expect(batch.get('missing')).toBeUndefined()

		// Fast single-server lookup path (uniqueNames.length === 1)
		const singleHit = await getMcpServerSecrets(db, { agentId, serverNames: ['github', 'github'] })
		expect(singleHit.size).toBe(1)
		expect(singleHit.get('github')?.headerName).toBe('Authorization')
		const singleMiss = await getMcpServerSecrets(db, { agentId, serverNames: ['nonexistent'] })
		expect(singleMiss.size).toBe(0)

		// Organization-scoped clearMcpServerSecret does not delete across orgs
		expect(
			await clearMcpServerSecret(db, {
				agentId,
				serverName: 'github',
				organizationId: 'other-org',
			}),
		).toBe(false)
		expect((await getMcpServerSecretStatus(db, { agentId, serverName: 'github' })).configured).toBe(
			true,
		)
	})
})
