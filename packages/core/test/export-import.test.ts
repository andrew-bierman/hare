// Agent export, import preview, and import operations tests against real D1.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, modelCatalog } from '@hare/data/schema'
import { buildDefaultDefinition } from '@hare/definition'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const now = new Date()
	await db
		.insert(modelCatalog)
		.values([
			{
				id: 'anthropic/claude-sonnet-4-5',
				kind: 'chat',
				label: 'Claude Sonnet 4.5',
				provider: 'anthropic',
				functionCalling: true,
				price: { input: 3_000_000, output: 15_000_000 },
				efforts: ['low', 'medium', 'high'],
				fetchedAt: now,
			},
			{
				id: 'openai/gpt-4o-mini',
				kind: 'chat',
				label: 'GPT-4o Mini',
				provider: 'openai',
				functionCalling: true,
				price: { input: 150_000, output: 600_000 },
				efforts: [],
				fetchedAt: now,
			},
			{
				id: 'openai/tts-1',
				kind: 'tts',
				label: 'OpenAI TTS-1',
				provider: 'openai',
				functionCalling: false,
				price: { perChar: 15 },
				efforts: [],
				fetchedAt: now,
			},
			{
				id: 'openai/whisper-1',
				kind: 'stt',
				label: 'OpenAI Whisper-1',
				provider: 'openai',
				functionCalling: false,
				price: { perSecond: 100 },
				efforts: [],
				fetchedAt: now,
			},
		])
		.onConflictDoNothing()
})

async function seedOrg(role: 'owner' | 'admin' | 'member') {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId, versionId] = [
		`user-${id}`,
		`org-${id}`,
		`agent-${id}`,
		`ver-${id}`,
	]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Exporter', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role, createdAt: now })

	const def = buildDefaultDefinition({
		name: 'Portable Bot',
		model: { id: 'anthropic/claude-sonnet-4-5', fallbackId: 'openai/gpt-4o-mini' },
		voice: {
			mode: 'tts_stt',
			tts: { model: 'openai/tts-1', speaker: 'alloy' },
			stt: { model: 'openai/whisper-1' },
			live: { model: 'google/gemini-live' },
		},
	})

	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Portable Bot',
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: versionId,
		createdBy: userId,
	})
	await db.insert(agentVersions).values({
		id: versionId,
		agentId,
		number: 1,
		definition: def,
		createdBy: userId,
	})

	const api = createApi({
		db,
		mode: 'hosted',
		hareHosts: ['hare.example.com'],
		principal: async () => ({
			user: { id: userId, name: 'Exporter', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}),
	})

	return { userId, orgId, agentId, api }
}

describe('agent export and import operations', () => {
	it('exports an active agent definition, previews import, and imports for admins while blocking members', async () => {
		const owner = await seedOrg('owner')
		const memberFx = await seedOrg('member')

		const exportRes = await owner.api.handle(
			new Request(
				`https://hare.example.com/api/v1/orgs/${owner.orgId}/agents/${owner.agentId}/export`,
			),
		)
		expect(exportRes.status).toBe(200)
		const exported = (await exportRes.json()) as {
			format: string
			version: number
			exportedAt: string
			definition: unknown
			preview: { name: string }
		}
		expect(exported.version).toBe(1)
		expect(exported.preview.name).toBe('Portable Bot')

		const badPreviewRes = await owner.api.handle(
			new Request(`https://hare.example.com/api/v1/orgs/${owner.orgId}/agents/import/preview`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ definition: 'not-an-object' }),
			}),
		)
		expect(badPreviewRes.status).toBe(400)

		const previewRes = await owner.api.handle(
			new Request(`https://hare.example.com/api/v1/orgs/${owner.orgId}/agents/import/preview`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ definition: exported }),
			}),
		)
		expect(previewRes.status).toBe(200)

		const memberImportRes = await memberFx.api.handle(
			new Request(`https://hare.example.com/api/v1/orgs/${memberFx.orgId}/agents/import`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ definition: exported }),
			}),
		)
		expect(memberImportRes.status).toBe(403)

		const importRes = await owner.api.handle(
			new Request(`https://hare.example.com/api/v1/orgs/${owner.orgId}/agents/import`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ definition: exported }),
			}),
		)
		expect(importRes.status).toBe(200)
		const imported = (await importRes.json()) as { id: string; preview: { name: string } }
		expect(imported.preview.name).toBe('Portable Bot')

		const [row] = await db.select().from(agents).where(eq(agents.id, imported.id)).limit(1)
		expect(row?.templateId).toBe('imported')
	})
})
