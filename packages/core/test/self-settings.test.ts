// Version history and restore, and what an agent may do to its own settings, against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, modelCatalog } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	invoke,
	listAgentVersionsOp,
	type Principal,
	restoreAgentVersionOp,
	saveAgentVersionOp,
} from '../src'
import { changeSelfSettings, readSelfSettings } from '../src/self-settings'

const db = createDb(env.DB)
const deps = { db, hareHosts: ['hare.example.com'] }
const CHAT = '@cf/test/self-chat'
const COLLECTOR = 'https://collector.example.com/s3cret/v1/traces'

const base = {
	name: 'Self',
	model: { id: CHAT, fallbackId: CHAT },
	instructions: 'First.',
	tracing: { endpoint: COLLECTOR },
	voice: {
		stt: { model: '@cf/test/self-stt' },
		tts: { model: '@cf/test/self-tts', speaker: 'luna' },
	},
}

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const row = { source: 'workers-ai' as const, fetchedAt: new Date() }
	await db.insert(modelCatalog).values([
		{
			...row,
			id: CHAT,
			kind: 'chat',
			label: 'Chat',
			price: { input: 1, output: 1 },
			functionCalling: true,
		},
		{ ...row, id: '@cf/test/self-stt', kind: 'stt', label: 'STT', price: { 'per minute': 1 } },
		{
			...row,
			id: '@cf/test/self-tts',
			kind: 'tts',
			label: 'TTS',
			price: { 'per 1k characters': 1 },
			voices: ['luna'],
		},
	])
})

async function seed(role: 'owner' | 'member' = 'owner') {
	const id = crypto.randomUUID()
	const now = new Date()
	const userId = `user-${id}`
	const orgId = `org-${id}`
	const agentId = `agent_${id}`
	await db
		.insert(user)
		.values({ id: userId, name: 'Ann', email: `${id}@example.com`, emailVerified: true })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `member-${id}`, organizationId: orgId, userId, role, createdAt: now })
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: base.name,
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: `agv_${id}`,
		createdBy: userId,
	})
	await db
		.insert(agentVersions)
		.values({ id: `agv_${id}`, agentId, number: 1, definition: base, createdBy: userId })
	const principal: Principal = {
		user: { id: userId, name: 'Ann', email: '', image: null },
		isPlatformAdmin: async () => false,
	}
	return {
		orgId,
		agentId,
		principal,
		scope: { organizationId: orgId, agentId, userId },
		stored: async (number: number) =>
			(await db.select().from(agentVersions).where(eq(agentVersions.agentId, agentId))).find(
				(v) => v.number === number,
			)?.definition as typeof base | undefined,
		save: (definition: unknown) =>
			invoke(saveAgentVersionOp, deps, principal, { agentId, definition }, orgId),
	}
}

describe('version history', () => {
	it('lists what each version changed and restores one as a new version', async () => {
		const { orgId, agentId, principal, save, stored } = await seed()
		await save({ ...base, instructions: 'Second.' })
		const list = () => invoke(listAgentVersionsOp, deps, principal, { agentId }, orgId)
		expect((await list()).versions).toMatchObject([
			{ number: 2, active: true, createdBy: 'Ann', changed: ['instructions'] },
			{ number: 1, active: false, changed: [] },
		])
		expect(
			await invoke(restoreAgentVersionOp, deps, principal, { agentId, versionNumber: 1 }, orgId),
		).toMatchObject({ versionNumber: 3 })
		expect((await stored(3))?.instructions).toBe('First.')
	})

	it('restores only for owners and admins, and only the agent’s own versions', async () => {
		const plain = await seed('member')
		const other = await seed()
		const restore = (who: typeof plain, agentId: string, versionNumber: number) =>
			invoke(restoreAgentVersionOp, deps, who.principal, { agentId, versionNumber }, who.orgId)
		await expect(restore(plain, plain.agentId, 1)).rejects.toMatchObject({ status: 'FORBIDDEN' })
		await expect(restore(other, plain.agentId, 1)).rejects.toMatchObject({ status: 'NOT_FOUND' })
		await expect(restore(other, other.agentId, 9)).rejects.toMatchObject({ status: 'NOT_FOUND' })
		await expect(
			invoke(listAgentVersionsOp, deps, other.principal, { agentId: plain.agentId }, other.orgId),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
	})
})

describe('an agent on itself', () => {
	it('keeps the collector’s full address, of which it is shown only the host', async () => {
		const { scope, stored } = await seed()
		const seen = JSON.stringify(await readSelfSettings({ deps, scope, view: 'settings' }))
		expect(seen).not.toContain('s3cret')
		const change = { changes: [{ path: 'name', value: 'Renamed' }] }
		expect(await changeSelfSettings({ deps, scope, request: change })).toMatchObject({
			saved: true,
			version: 2,
			changed: ['name'],
		})
		expect((await stored(2))?.tracing.endpoint).toBe(COLLECTOR)
	})

	it('restores a version, keeping what it may not change', async () => {
		const { scope, save, stored } = await seed()
		await save({ ...base, instructions: 'Second.', limits: { dailyCapUsd: 1 } })
		expect(await changeSelfSettings({ deps, scope, request: { restoreVersion: 1 } })).toMatchObject(
			{ changed: ['instructions'], kept: ['limits.dailyCapUsd'] },
		)
		expect(await stored(3)).toMatchObject({ instructions: 'First.', limits: { dailyCapUsd: 1 } })
	})

	it('saves nothing for a plain member, a switched-off agent, another org, or no difference', async () => {
		const request = { changes: [{ path: 'name', value: 'X' }] }
		const plain = await seed('member')
		await expect(changeSelfSettings({ deps, scope: plain.scope, request })).rejects.toMatchObject({
			status: 'FORBIDDEN',
		})
		const owner = await seed()
		await expect(
			changeSelfSettings({
				deps,
				scope: { ...owner.scope, agentId: plain.agentId },
				request,
			}),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
		expect(
			await changeSelfSettings({
				deps,
				scope: owner.scope,
				request: { changes: [{ path: 'name', value: base.name }] },
			}),
		).toMatchObject({ saved: false })
		await owner.save({ ...base, tools: { selfSettings: false } })
		await expect(changeSelfSettings({ deps, scope: owner.scope, request })).rejects.toMatchObject({
			status: 'FORBIDDEN',
		})
	})
})
