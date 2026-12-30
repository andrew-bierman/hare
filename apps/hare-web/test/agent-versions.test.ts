import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createAgentOp, invoke } from '@hare/core'
import { createDb } from '@hare/data'
import { member } from '@hare/data/auth-schema'
import { agents, agentVersions, modelCatalog } from '@hare/data/schema'
import {
	apiV1AgentDefinition,
	apiV1AgentVersion,
	apiV1AgentVersions,
	apiV1Error,
	apiV1RestoreVersion,
	apiV1SaveVersion,
} from '@hare/definition'
import {
	DEFAULT_FALLBACK_CHAT_MODEL_ID,
	DEFAULT_STT_MODEL_ID,
	DEFAULT_TTS_MODEL_ID,
	DEFAULT_TTS_SPEAKER,
} from '@hare/kit'
import { asc, count, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import { api, auth, nativeSignIn, signUp } from './helpers'

const db = createDb(env.DB)
const CHAT_MODEL = '@cf/test/priced-tools'
const RETIRED_MODEL = '@cf/test/retired'
const SECRET_ENDPOINT =
	'https://otel-user:s3cret-pass@otlp.example.com/v1/traces?api_key=s3cret-key&dataset=prod'
const NO_SUCH_VERSION = 'No such version for this agent.'

const price = { input: 100_000, cachedInput: 10_000, output: 300_000 }
const chatModel = (id: string, label: string) => ({
	id,
	kind: 'chat' as const,
	source: 'workers-ai' as const,
	label,
	price,
	contextWindow: 128_000,
	functionCalling: true,
	fetchedAt: new Date(),
})

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	// Version 1 comes from the template, so every model it defaults to must be offered, or restoring
	// it fails validation: the chosen chat model, the template's fallback and the default voice models.
	await db.insert(modelCatalog).values([
		chatModel(CHAT_MODEL, 'Priced'),
		chatModel(DEFAULT_FALLBACK_CHAT_MODEL_ID, 'Default fallback'),
		{
			id: DEFAULT_TTS_MODEL_ID,
			kind: 'tts',
			source: 'workers-ai',
			label: 'Default TTS',
			price: { 'per 1k characters': 15_000 },
			voices: [DEFAULT_TTS_SPEAKER, 'luna'],
			fetchedAt: new Date(),
		},
		{
			id: DEFAULT_STT_MODEL_ID,
			kind: 'stt',
			source: 'workers-ai',
			label: 'Default STT',
			price: { 'per audio minute': 7_700 },
			fetchedAt: new Date(),
		},
	])
})

type Account = Awaited<ReturnType<typeof signUp>>
type Definition = ReturnType<typeof apiV1AgentDefinition.parse>['definition']

async function createAgent(options: { owner: Account; organizationId: string; name: string }) {
	const { owner } = options
	const { id } = await invoke(
		createAgentOp,
		{ db },
		{
			user: {
				id: owner.user.id,
				name: owner.user.name,
				email: owner.user.email,
				image: owner.user.image ?? null,
			},
			isPlatformAdmin: async () => false,
		},
		{ templateId: 'assistant', name: options.name, modelId: CHAT_MODEL },
		options.organizationId,
	)
	return id
}

/** A fresh org whose owner has one agent on version 1, and the owner's bearer token. */
async function seed(tag: string) {
	const owner = await signUp(`versions-${tag}-owner@example.com`)
	const { organizationId } = await requireMember({ auth, headers: owner.headers })
	const agentId = await createAgent({ owner, organizationId, name: 'Helper' })
	const token = (await nativeSignIn(owner.headers)).access_token
	return {
		owner,
		organizationId,
		agentId,
		token,
		base: `/orgs/${organizationId}/agents/${agentId}`,
	}
}

/** Adds a user to an org with the given role and signs them in. */
async function join(options: { email: string; organizationId: string; role: 'admin' | 'member' }) {
	const account = await signUp(options.email)
	await db.insert(member).values({
		id: crypto.randomUUID(),
		organizationId: options.organizationId,
		userId: account.user.id,
		role: options.role,
		createdAt: new Date(),
	})
	return { ...account, token: (await nativeSignIn(account.headers)).access_token }
}

const post = (path: string, token?: string, body?: unknown) =>
	api(path, token, {
		method: 'POST',
		...(body === undefined
			? {}
			: { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
	})

async function activeDefinition(options: { base: string; token: string }) {
	const res = await api(`${options.base}/definition`, options.token)
	expect(res.status).toBe(200)
	return apiV1AgentDefinition.parse(await res.json())
}

/** Saves the active definition with `change` applied, through the normal save route. */
async function saveVersion(options: {
	base: string
	token: string
	change: (definition: Definition) => Definition
}) {
	const current = await activeDefinition(options)
	const res = await post(`${options.base}/versions`, options.token, {
		definition: options.change(current.definition),
	})
	expect(res.status).toBe(200)
	return apiV1SaveVersion.parse(await res.json())
}

const rename = (name: string) => (definition: Definition) => ({ ...definition, name })

async function listVersions(options: { base: string; token: string; query?: string }) {
	const res = await api(`${options.base}/versions${options.query ?? ''}`, options.token)
	expect(res.status).toBe(200)
	return apiV1AgentVersions.parse(await res.json())
}

async function getVersion(options: { base: string; token: string; versionId: string }) {
	const res = await api(`${options.base}/versions/${options.versionId}`, options.token)
	expect(res.status).toBe(200)
	return apiV1AgentVersion.parse(await res.json())
}

const restore = (options: { base: string; token?: string; versionId: string }) =>
	post(`${options.base}/versions/${options.versionId}/restore`, options.token)

/** The agent's stored version rows, oldest first, straight from D1. */
const storedVersions = (agentId: string) =>
	db
		.select()
		.from(agentVersions)
		.where(eq(agentVersions.agentId, agentId))
		.orderBy(asc(agentVersions.number))

async function totalVersionRows() {
	const [row] = await db.select({ total: count() }).from(agentVersions)
	return row?.total ?? 0
}

async function activeVersionId(agentId: string) {
	const [row] = await db
		.select({ activeVersionId: agents.activeVersionId })
		.from(agents)
		.where(eq(agents.id, agentId))
	return row?.activeVersionId ?? null
}

/** The version id for a version number, read from the list route. */
async function versionIdOf(options: { base: string; token: string; number: number }) {
	const { versions } = await listVersions(options)
	const found = versions.find((v) => v.number === options.number)
	if (!found) throw new Error(`No version ${options.number}`)
	return found.id
}

/**
 * Stores a version whose OTLP endpoint carries credentials, as rows saved before the save path
 * refused them do. It is written straight to D1 because the save route no longer accepts one.
 */
async function storeCredentialedVersion(options: { agentId: string; userId: string }) {
	const rows = await storedVersions(options.agentId)
	const latest = rows.at(-1)
	if (!latest) throw new Error('Agent has no versions')
	const id = `agv_${crypto.randomUUID()}`
	await db.insert(agentVersions).values({
		id,
		agentId: options.agentId,
		number: latest.number + 1,
		definition: {
			...(latest.definition as Record<string, unknown>),
			name: 'Traced',
			tracing: { enabled: true, endpoint: SECRET_ENDPOINT, content: false },
		},
		createdBy: options.userId,
	})
	return { id, number: latest.number + 1 }
}

const storedEndpoint = (row: { definition: unknown }) =>
	(row.definition as { tracing?: { endpoint?: string | null } }).tracing?.endpoint ?? null

describe('agent version history and rollback', () => {
	it('should list versions newest first with one active row, authors and no definitions', async () => {
		const ctx = await seed('list')
		await saveVersion({ ...ctx, change: rename('Second') })
		const third = await saveVersion({ ...ctx, change: rename('Third') })

		const res = await api(`${ctx.base}/versions`, ctx.token)
		expect(res.status).toBe(200)
		const raw = await res.json<{ versions: Record<string, unknown>[] }>()
		const { versions, nextBefore } = apiV1AgentVersions.parse(raw)

		expect(versions.map((v) => v.number)).toEqual([3, 2, 1])
		expect(nextBefore).toBeNull()
		expect(versions.filter((v) => v.active).map((v) => v.id)).toEqual([third.versionId])
		for (const version of versions) {
			expect(version.createdBy).toEqual({ id: ctx.owner.user.id, name: ctx.owner.user.name })
			expect(Number.isNaN(Date.parse(version.createdAt))).toBe(false)
		}
		expect(raw.versions).toHaveLength(3)
		for (const row of raw.versions) {
			expect(row).not.toHaveProperty('definition')
		}
		expect(JSON.stringify(raw)).not.toContain('"instructions"')
	})

	it('should page through every version with limit=1 and reject an invalid limit', async () => {
		const ctx = await seed('page')
		await saveVersion({ ...ctx, change: rename('Second') })
		await saveVersion({ ...ctx, change: rename('Third') })

		const seen: number[] = []
		let query = '?limit=1'
		for (let page = 0; page < 10; page++) {
			const { versions, nextBefore } = await listVersions({ ...ctx, query })
			expect(versions).toHaveLength(1)
			seen.push(...versions.map((v) => v.number))
			if (nextBefore === null) break
			query = `?limit=1&before=${nextBefore}`
		}
		expect(seen).toEqual([3, 2, 1])

		// The default page holds them all, and a wider explicit limit is accepted.
		expect((await listVersions({ ...ctx, query: '?limit=100' })).versions).toHaveLength(3)
		const two = await listVersions({ ...ctx, query: '?limit=2' })
		expect(two.versions.map((v) => v.number)).toEqual([3, 2])
		expect(two.nextBefore).toBe(2)

		for (const limit of ['0', '101', 'abc']) {
			const res = await api(`${ctx.base}/versions?limit=${limit}`, ctx.token)
			expect(res.status, `limit=${limit}`).toBeGreaterThanOrEqual(400)
			expect(res.status, `limit=${limit}`).toBeLessThan(500)
		}
	})

	it('should return an old version’s stored definition and mask tracing credentials for a member', async () => {
		const ctx = await seed('get')
		await saveVersion({ ...ctx, change: rename('Renamed') })
		const traced = await storeCredentialedVersion({
			agentId: ctx.agentId,
			userId: ctx.owner.user.id,
		})
		const guest = await join({
			email: 'versions-get-member@example.com',
			organizationId: ctx.organizationId,
			role: 'member',
		})
		const asGuest = { base: ctx.base, token: guest.token }

		const first = await getVersion({
			...asGuest,
			versionId: await versionIdOf({ ...ctx, number: 1 }),
		})
		expect(first.version).toMatchObject({ number: 1, active: false })
		expect(first.problem).toBeNull()
		expect(first.definition?.name).toBe('Helper')
		expect((await activeDefinition(asGuest)).definition.name).toBe('Renamed')

		const res = await api(`${ctx.base}/versions/${traced.id}`, guest.token)
		expect(res.status).toBe(200)
		const text = await res.text()
		expect(text).not.toContain('s3cret')
		expect(text).not.toContain('otel-user')
		const masked = apiV1AgentVersion.parse(JSON.parse(text))
		const endpoint = new URL(masked.definition?.tracing.endpoint ?? '')
		expect(endpoint.hostname).toBe('otlp.example.com')
		expect(endpoint.pathname).toBe('/v1/traces')
		expect(endpoint.searchParams.get('dataset')).toBe('prod')
		// The stored row still has the real endpoint: masking happens on read only.
		const rows = await storedVersions(ctx.agentId)
		expect(storedEndpoint(rows[2] ?? { definition: null })).toBe(SECRET_ENDPOINT)
	})

	it('should restore version 1 as a new version 4 without touching history', async () => {
		const ctx = await seed('restore')
		await saveVersion({ ...ctx, change: rename('Second') })
		await saveVersion({
			...ctx,
			change: (d) => ({ ...d, name: 'Third', instructions: 'Answer only in haiku.' }),
		})
		const admin = await join({
			email: 'versions-restore-admin@example.com',
			organizationId: ctx.organizationId,
			role: 'admin',
		})

		const rowsBefore = await storedVersions(ctx.agentId)
		expect(rowsBefore.map((r) => r.number)).toEqual([1, 2, 3])
		const readsBefore = await Promise.all(
			rowsBefore.map((r) => getVersion({ ...ctx, versionId: r.id })),
		)
		const v1 = readsBefore[0]
		if (!v1?.definition) throw new Error('Version 1 has no readable definition')
		expect(v1.definition.name).toBe('Helper')

		const res = await restore({ base: ctx.base, token: admin.token, versionId: v1.version.id })
		expect(res.status, await res.clone().text()).toBe(200)
		const restored = apiV1RestoreVersion.parse(await res.json())
		expect(restored.versionNumber).toBe(4)
		expect(restored.restoredFromNumber).toBe(1)

		// History is immutable: rows 1–3 are exactly what they were, timestamps included.
		const rowsAfter = await storedVersions(ctx.agentId)
		expect(rowsAfter.map((r) => r.number)).toEqual([1, 2, 3, 4])
		expect(rowsAfter.slice(0, 3)).toEqual(rowsBefore)
		expect(JSON.stringify(rowsAfter.slice(0, 3))).toBe(JSON.stringify(rowsBefore))
		const readsAfter = await Promise.all(
			rowsBefore.map((r) => getVersion({ ...ctx, versionId: r.id })),
		)
		expect(readsAfter.map((r) => r.definition)).toEqual(readsBefore.map((r) => r.definition))
		expect(readsAfter.map((r) => r.version.createdAt)).toEqual(
			readsBefore.map((r) => r.version.createdAt),
		)
		expect(readsAfter.map((r) => r.version.createdBy?.id)).toEqual([
			ctx.owner.user.id,
			ctx.owner.user.id,
			ctx.owner.user.id,
		])

		// Version 4 is a new row holding version 1's definition, authored by whoever restored it.
		expect(restored.versionId).not.toBe(v1.version.id)
		expect(rowsAfter[3]?.id).toBe(restored.versionId)
		const v4 = await getVersion({ ...ctx, versionId: restored.versionId })
		expect(v4.definition).toEqual(v1.definition)
		expect(v4.version).toMatchObject({ number: 4, active: true })
		expect(v4.version.createdBy).toEqual({ id: admin.user.id, name: admin.user.name })

		const current = await activeDefinition(ctx)
		expect(current.agent).toEqual({ id: ctx.agentId, name: 'Helper', versionNumber: 4 })
		expect(current.definition).toEqual(v1.definition)
		expect(current.definition.instructions).not.toBe('Answer only in haiku.')

		const { versions } = await listVersions(ctx)
		expect(versions.map((v) => v.number)).toEqual([4, 3, 2, 1])
		expect(versions.filter((v) => v.active).map((v) => v.number)).toEqual([4])
	})

	it('should answer 409 when restoring the active version and write nothing', async () => {
		const ctx = await seed('active')
		await saveVersion({ ...ctx, change: rename('Second') })
		const third = await saveVersion({ ...ctx, change: rename('Third') })
		const rowsBefore = await storedVersions(ctx.agentId)

		const res = await restore({ ...ctx, versionId: third.versionId })
		expect(res.status).toBe(409)
		expect(apiV1Error.parse(await res.json()).message).toBe('Version 3 is already active.')

		expect(await storedVersions(ctx.agentId)).toEqual(rowsBefore)
		expect(await activeVersionId(ctx.agentId)).toBe(third.versionId)
		expect((await listVersions(ctx)).versions).toHaveLength(3)
	})

	it('should let a plain member list and get but not restore', async () => {
		const ctx = await seed('member')
		const second = await saveVersion({ ...ctx, change: rename('Second') })
		const guest = await join({
			email: 'versions-member-guest@example.com',
			organizationId: ctx.organizationId,
			role: 'member',
		})
		const asGuest = { base: ctx.base, token: guest.token }

		const { versions } = await listVersions(asGuest)
		expect(versions.map((v) => v.number)).toEqual([2, 1])
		const firstId = versions[1]?.id ?? ''
		expect((await getVersion({ ...asGuest, versionId: firstId })).definition?.name).toBe('Helper')

		const rowsBefore = await storedVersions(ctx.agentId)
		const res = await restore({ ...asGuest, versionId: firstId })
		expect(res.status).toBe(403)
		expect(await storedVersions(ctx.agentId)).toEqual(rowsBefore)
		expect(await activeVersionId(ctx.agentId)).toBe(second.versionId)
	})

	it('should hide another org’s versions behind the same answer as a missing one', async () => {
		const ctx = await seed('tenant')
		await saveVersion({ ...ctx, change: rename('Second') })
		const firstId = await versionIdOf({ ...ctx, number: 1 })
		const outsider = await signUp('versions-tenant-outsider@example.com')
		const { organizationId: outsiderOrgId } = await requireMember({
			auth,
			headers: outsider.headers,
		})
		const token = (await nativeSignIn(outsider.headers)).access_token
		const rowsBefore = await storedVersions(ctx.agentId)
		const totalBefore = await totalVersionRows()
		const activeBefore = await activeVersionId(ctx.agentId)

		const answer = async (res: Response) => ({ status: res.status, body: await res.json() })
		const probes = (options: { orgId: string; agentId: string; versionId: string }) => {
			const base = `/orgs/${options.orgId}/agents/${options.agentId}`
			return Promise.all([
				api(`${base}/versions`, token).then(answer),
				api(`${base}/versions/${options.versionId}`, token).then(answer),
				restore({ base, token, versionId: options.versionId }).then(answer),
			])
		}
		const missing = { agentId: 'agent_does-not-exist', versionId: 'agv_does-not-exist' }

		// Under the outsider's own org, the real agent and version ids are simply not found.
		const real = await probes({ orgId: outsiderOrgId, agentId: ctx.agentId, versionId: firstId })
		expect(real.map((r) => r.status)).toEqual([404, 404, 404])
		expect(real).toEqual(await probes({ orgId: outsiderOrgId, ...missing }))

		// Addressing the other org directly is refused the same way whether or not the ids exist.
		const direct = await probes({
			orgId: ctx.organizationId,
			agentId: ctx.agentId,
			versionId: firstId,
		})
		for (const { status } of direct) expect([403, 404]).toContain(status)
		expect(direct).toEqual(await probes({ orgId: ctx.organizationId, ...missing }))
		expect(JSON.stringify([real, direct])).not.toContain('Helper')

		expect(await storedVersions(ctx.agentId)).toEqual(rowsBefore)
		expect(await totalVersionRows()).toBe(totalBefore)
		expect(await activeVersionId(ctx.agentId)).toBe(activeBefore)

		// The owner asking for an agent that does not exist gets a 404 as well.
		const unknownAgent = `/orgs/${ctx.organizationId}/agents/${missing.agentId}/versions`
		expect((await api(unknownAgent, ctx.token)).status).toBe(404)
	})

	it('should not find a version that belongs to a different agent in the same org', async () => {
		const ctx = await seed('sibling')
		await saveVersion({ ...ctx, change: rename('Second') })
		const siblingId = await createAgent({
			owner: ctx.owner,
			organizationId: ctx.organizationId,
			name: 'Sibling',
		})
		const siblingBase = `/orgs/${ctx.organizationId}/agents/${siblingId}`
		await saveVersion({ base: siblingBase, token: ctx.token, change: rename('Sibling two') })
		// Not the sibling's active version, so only the agent mismatch can refuse the restore.
		const siblingFirstId = await versionIdOf({ base: siblingBase, token: ctx.token, number: 1 })
		const totalBefore = await totalVersionRows()
		const activeBefore = await activeVersionId(ctx.agentId)

		const read = await api(`${ctx.base}/versions/${siblingFirstId}`, ctx.token)
		expect(read.status).toBe(404)
		expect(apiV1Error.parse(await read.json()).message).toBe(NO_SUCH_VERSION)

		const res = await restore({ ...ctx, versionId: siblingFirstId })
		expect(res.status).toBe(404)
		expect(apiV1Error.parse(await res.json()).message).toBe(NO_SUCH_VERSION)

		expect(await totalVersionRows()).toBe(totalBefore)
		expect(await activeVersionId(ctx.agentId)).toBe(activeBefore)
		expect(await storedVersions(siblingId)).toHaveLength(2)
	})

	it('should refuse to restore a version whose model has left the catalog', async () => {
		const ctx = await seed('retired')
		await db.insert(modelCatalog).values(chatModel(RETIRED_MODEL, 'Retired'))
		const second = await saveVersion({
			...ctx,
			change: (d) => ({ ...d, name: 'On retired', model: { ...d.model, id: RETIRED_MODEL } }),
		})
		const third = await saveVersion({
			...ctx,
			change: (d) => ({ ...d, name: 'Moved on', model: { ...d.model, id: CHAT_MODEL } }),
		})
		await db.delete(modelCatalog).where(eq(modelCatalog.id, RETIRED_MODEL))
		const rowsBefore = await storedVersions(ctx.agentId)

		const res = await restore({ ...ctx, versionId: second.versionId })
		expect(res.status).toBe(400)
		const { message } = apiV1Error.parse(await res.json())
		expect(message.startsWith('Version 2 can no longer be restored: ')).toBe(true)
		expect(message.length).toBeGreaterThan('Version 2 can no longer be restored: '.length)

		expect(await storedVersions(ctx.agentId)).toEqual(rowsBefore)
		expect(await activeVersionId(ctx.agentId)).toBe(third.versionId)
		const { versions } = await listVersions(ctx)
		expect(versions.filter((v) => v.active).map((v) => v.number)).toEqual([3])
		// The version is still readable, and version 1 (all models offered) still restores.
		expect((await getVersion({ ...ctx, versionId: second.versionId })).definition?.model.id).toBe(
			RETIRED_MODEL,
		)
		const first = await restore({ ...ctx, versionId: rowsBefore[0]?.id ?? '' })
		expect(first.status, await first.clone().text()).toBe(200)
	})

	it('should answer 401 to unauthenticated list, get and restore', async () => {
		const ctx = await seed('anon')
		await saveVersion({ ...ctx, change: rename('Second') })
		const firstId = await versionIdOf({ ...ctx, number: 1 })
		const rowsBefore = await storedVersions(ctx.agentId)

		expect((await api(`${ctx.base}/versions`)).status).toBe(401)
		expect((await api(`${ctx.base}/versions/${firstId}`)).status).toBe(401)
		expect((await restore({ base: ctx.base, versionId: firstId })).status).toBe(401)
		expect((await api(`${ctx.base}/versions`, 'not-a-real-token')).status).toBe(401)

		expect(await storedVersions(ctx.agentId)).toEqual(rowsBefore)
	})

	it('should keep the real tracing endpoint when restoring a version that carries credentials', async () => {
		const ctx = await seed('traced')
		const traced = await storeCredentialedVersion({
			agentId: ctx.agentId,
			userId: ctx.owner.user.id,
		})
		await saveVersion({ ...ctx, change: rename('Third') })

		const res = await restore({ ...ctx, versionId: traced.id })
		expect(res.status, await res.clone().text()).toBe(200)
		const restored = apiV1RestoreVersion.parse(await res.json())
		expect(restored.restoredFromNumber).toBe(traced.number)

		const rows = await storedVersions(ctx.agentId)
		const row = rows.find((r) => r.id === restored.versionId)
		expect(row?.number).toBe(4)
		expect(storedEndpoint(row ?? { definition: null })).toBe(SECRET_ENDPOINT)
	})

	it('should never store a masked tracing endpoint when a credentialed version is restored', async () => {
		const ctx = await seed('masked')
		const traced = await storeCredentialedVersion({
			agentId: ctx.agentId,
			userId: ctx.owner.user.id,
		})
		await saveVersion({ ...ctx, change: rename('Third') })
		// What a client holds after reading the version is the masked endpoint, never the real one.
		const read = await getVersion({ ...ctx, versionId: traced.id })
		expect(read.definition?.tracing.endpoint).not.toBe(SECRET_ENDPOINT)

		await restore({ ...ctx, versionId: traced.id })

		const endpoints = (await storedVersions(ctx.agentId)).map(storedEndpoint)
		for (const endpoint of endpoints) {
			expect([null, SECRET_ENDPOINT]).toContain(endpoint)
		}
		expect(endpoints[1]).toBe(SECRET_ENDPOINT)
	})
})
