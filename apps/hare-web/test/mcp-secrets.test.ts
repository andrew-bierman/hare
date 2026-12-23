import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	clearMcpServerSecretOp,
	getMcpServerSecretStatusOp,
	invoke,
	type OperationDeps,
	type OrgRole,
	type Principal,
	setMcpServerSecretOp,
} from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agentMcpServerSecrets, agents } from '@hare/data/schema'
import { decryptMcpHeaderSecret, mcpHeaderSecretAad } from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

const db = createDb(env.DB)

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function randomKek() {
	return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
}

function makePrincipal(userId: string): Principal {
	return {
		user: { id: userId, name: 'MCP Secret Test', email: `${userId}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
}

async function seedOrg(role: OrgRole = 'owner') {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u_${id}`
	const orgId = `org_${id}`
	const agentId = `agent_${id}`
	const now = new Date()
	await db.insert(user).values({
		id: userId,
		name: 'MCP Secret Test',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(organization).values({
		id: orgId,
		name: `MCP Secret Org ${id}`,
		slug: `mcp-secret-${id}`,
		createdAt: now,
	})
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: orgId,
		userId,
		role,
		createdAt: now,
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'MCP Secret Agent',
		templateId: 'assistant',
		templateVersion: 1,
		status: 'active',
		createdBy: userId,
		createdAt: now,
	})
	return { userId, orgId, agentId, principal: makePrincipal(userId) }
}

async function addMember(orgId: string, role: OrgRole) {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u_${id}`
	const now = new Date()
	await db.insert(user).values({
		id: userId,
		name: 'MCP Secret Teammate',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: orgId,
		userId,
		role,
		createdAt: now,
	})
	return { userId, principal: makePrincipal(userId) }
}

async function storedRows(agentId: string, serverName: string) {
	return db
		.select()
		.from(agentMcpServerSecrets)
		.where(
			and(
				eq(agentMcpServerSecrets.agentId, agentId),
				eq(agentMcpServerSecrets.serverName, serverName),
			),
		)
}

describe('MCP header secret operations', () => {
	it('sets, inspects, and clears a secret without leaking plaintext or ciphertext', async () => {
		const owner = await seedOrg('owner')
		const mcpKek = randomKek()
		const webhookKek = randomKek()
		const deps: OperationDeps = { db, mcpSecretKek: mcpKek, webhookKek }
		const secret = 'Bearer super-secret-token-123'

		const set = await invoke(
			setMcpServerSecretOp,
			deps,
			owner.principal,
			{
				agentId: owner.agentId,
				serverName: 'github',
				headerName: 'Authorization',
				secret,
			},
			owner.orgId,
		)
		expect(set.configured).toBe(true)
		expect(set.headerName).toBe('Authorization')
		expect(typeof set.updatedAt).toBe('string')
		expect(set.updatedAt?.length).toBeGreaterThan(0)
		expect(Object.keys(set).sort()).toEqual(['configured', 'headerName', 'updatedAt'])
		expect(JSON.stringify(set)).not.toContain(secret)
		expect(JSON.stringify(set)).not.toMatch(/ciphertext|iv|secret"/)

		// Stored encrypted under MCP_SECRET_KEK with AAD bound to org:agent:server.
		const [row] = await storedRows(owner.agentId, 'github')
		expect(row).toMatchObject({
			organizationId: owner.orgId,
			headerName: 'Authorization',
		})
		expect(row.ciphertext).not.toContain(secret)
		expect(row.iv).toBeTruthy()
		const aad = mcpHeaderSecretAad({
			organizationId: owner.orgId,
			agentId: owner.agentId,
			serverName: 'github',
		})
		expect(
			await decryptMcpHeaderSecret({
				kek: mcpKek,
				ciphertext: row.ciphertext,
				iv: row.iv,
				aad,
			}),
		).toBe(secret)
		// The MCP KEK takes precedence over WEBHOOK_KEK; wrong AAD or key must fail.
		await expect(
			decryptMcpHeaderSecret({
				kek: webhookKek,
				ciphertext: row.ciphertext,
				iv: row.iv,
				aad,
			}),
		).rejects.toThrow()
		await expect(
			decryptMcpHeaderSecret({
				kek: mcpKek,
				ciphertext: row.ciphertext,
				iv: row.iv,
				aad: mcpHeaderSecretAad({
					organizationId: owner.orgId,
					agentId: owner.agentId,
					serverName: 'linear',
				}),
			}),
		).rejects.toThrow()

		const status = await invoke(
			getMcpServerSecretStatusOp,
			deps,
			owner.principal,
			{ agentId: owner.agentId, serverName: 'github' },
			owner.orgId,
		)
		expect(status).toEqual(set)
		expect(Object.keys(status).sort()).toEqual(['configured', 'headerName', 'updatedAt'])
		expect(JSON.stringify(status)).not.toContain(secret)

		// A second server is independent; clearing one leaves the other configured.
		await invoke(
			setMcpServerSecretOp,
			deps,
			owner.principal,
			{
				agentId: owner.agentId,
				serverName: 'linear',
				headerName: 'X-Api-Key',
				secret: 'linear-secret',
			},
			owner.orgId,
		)

		const cleared = await invoke(
			clearMcpServerSecretOp,
			deps,
			owner.principal,
			{ agentId: owner.agentId, serverName: 'github' },
			owner.orgId,
		)
		expect(cleared).toEqual({ configured: false, headerName: null, updatedAt: null })
		expect(Object.keys(cleared).sort()).toEqual(['configured', 'headerName', 'updatedAt'])
		expect(await storedRows(owner.agentId, 'github')).toHaveLength(0)

		const afterClear = await invoke(
			getMcpServerSecretStatusOp,
			deps,
			owner.principal,
			{ agentId: owner.agentId, serverName: 'github' },
			owner.orgId,
		)
		expect(afterClear).toEqual(cleared)
		const linear = await invoke(
			getMcpServerSecretStatusOp,
			deps,
			owner.principal,
			{ agentId: owner.agentId, serverName: 'linear' },
			owner.orgId,
		)
		expect(linear).toMatchObject({ configured: true, headerName: 'X-Api-Key' })
	})

	it('falls back from MCP_SECRET_KEK to WEBHOOK_KEK and rejects when neither is configured', async () => {
		const owner = await seedOrg('owner')
		const webhookKek = randomKek()
		const secret = 'Bearer fallback-secret'

		const set = await invoke(
			setMcpServerSecretOp,
			{ db, webhookKek },
			owner.principal,
			{
				agentId: owner.agentId,
				serverName: 'github',
				headerName: 'Authorization',
				secret,
			},
			owner.orgId,
		)
		expect(set.configured).toBe(true)
		const [row] = await storedRows(owner.agentId, 'github')
		expect(
			await decryptMcpHeaderSecret({
				kek: webhookKek,
				ciphertext: row.ciphertext,
				iv: row.iv,
				aad: mcpHeaderSecretAad({
					organizationId: owner.orgId,
					agentId: owner.agentId,
					serverName: 'github',
				}),
			}),
		).toBe(secret)

		await expect(
			invoke(
				setMcpServerSecretOp,
				{ db },
				owner.principal,
				{
					agentId: owner.agentId,
					serverName: 'linear',
					headerName: 'Authorization',
					secret,
				},
				owner.orgId,
			),
		).rejects.toMatchObject({ status: 'BAD_REQUEST', httpStatus: 400 })
		expect(await storedRows(owner.agentId, 'linear')).toHaveLength(0)
	})

	it('lets members read status while only owners/admins may set or clear', async () => {
		const owner = await seedOrg('owner')
		const admin = await addMember(owner.orgId, 'admin')
		const plainMember = await addMember(owner.orgId, 'member')
		const deps: OperationDeps = { db, webhookKek: randomKek() }
		const target = { agentId: owner.agentId, serverName: 'github' }

		const memberStatus = await invoke(
			getMcpServerSecretStatusOp,
			deps,
			plainMember.principal,
			target,
			owner.orgId,
		)
		expect(memberStatus).toEqual({ configured: false, headerName: null, updatedAt: null })

		const setInput = { ...target, headerName: 'Authorization', secret: 'nope' }
		await expect(
			invoke(setMcpServerSecretOp, deps, plainMember.principal, setInput, owner.orgId),
		).rejects.toMatchObject({ status: 'FORBIDDEN', httpStatus: 403 })
		await expect(
			invoke(clearMcpServerSecretOp, deps, plainMember.principal, target, owner.orgId),
		).rejects.toMatchObject({ status: 'FORBIDDEN', httpStatus: 403 })

		// Admin and owner may set and clear.
		await expect(
			invoke(setMcpServerSecretOp, deps, admin.principal, setInput, owner.orgId),
		).resolves.toMatchObject({ configured: true })
		await expect(
			invoke(clearMcpServerSecretOp, deps, admin.principal, target, owner.orgId),
		).resolves.toEqual({ configured: false, headerName: null, updatedAt: null })
		await expect(
			invoke(setMcpServerSecretOp, deps, owner.principal, setInput, owner.orgId),
		).resolves.toMatchObject({ configured: true })

		// Outsiders cannot even read status.
		const outsiderId = `u_${crypto.randomUUID().slice(0, 8)}`
		const now = new Date()
		await db.insert(user).values({
			id: outsiderId,
			name: 'Outsider',
			email: `${outsiderId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		})
		await expect(
			invoke(getMcpServerSecretStatusOp, deps, makePrincipal(outsiderId), target, owner.orgId),
		).rejects.toMatchObject({ status: 'FORBIDDEN', httpStatus: 403 })
	})

	it('rejects agents outside the authorized organization and invalid inputs', async () => {
		const owner = await seedOrg('owner')
		const other = await seedOrg('owner')
		const deps: OperationDeps = { db, webhookKek: randomKek() }

		await expect(
			invoke(
				getMcpServerSecretStatusOp,
				deps,
				owner.principal,
				{ agentId: other.agentId, serverName: 'github' },
				owner.orgId,
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND', httpStatus: 404 })
		await expect(
			invoke(
				setMcpServerSecretOp,
				deps,
				owner.principal,
				{
					agentId: other.agentId,
					serverName: 'github',
					headerName: 'Authorization',
					secret: 'nope',
				},
				owner.orgId,
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND', httpStatus: 404 })
		await expect(
			invoke(
				clearMcpServerSecretOp,
				deps,
				owner.principal,
				{ agentId: other.agentId, serverName: 'github' },
				owner.orgId,
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND', httpStatus: 404 })
		expect(await storedRows(other.agentId, 'github')).toHaveLength(0)

		for (const input of [
			{ headerName: 'Authorization', secret: '' },
			{ headerName: 'Bad Header', secret: 'value' },
			{ headerName: 'Authorization', secret: 'value\r\nX-Injected: yes' },
		]) {
			await expect(
				invoke(
					setMcpServerSecretOp,
					deps,
					owner.principal,
					{ agentId: owner.agentId, serverName: 'github', ...input },
					owner.orgId,
				),
			).rejects.toMatchObject({ status: 'BAD_REQUEST', httpStatus: 400 })
		}
		expect(await storedRows(owner.agentId, 'github')).toHaveLength(0)
	})
})
