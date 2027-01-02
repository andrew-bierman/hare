// Per-agent Standard Webhooks endpoint operations over real D1 and Elysia HTTP routes.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createDb,
	getWebhookEndpoint,
	hasWebhookDelivery,
	recordWebhookDelivery,
	updateWebhookEndpointStatus,
} from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { decryptWebhookSecret, WEBHOOK_SECRET_PREFIX, webhookSecretAad } from '@hare/kit'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	createApi,
	createOrRotateWebhookEndpointOp,
	deleteWebhookEndpointOp,
	getWebhookEndpointOp,
	type OrgRole,
	type Principal,
	SetWebhookEnabledBody,
	setWebhookEndpointEnabledOp,
	webhookEndpointUrl,
} from '../src'

const db = createDb(env.DB)
const KEK = btoa('0123456789abcdef0123456789abcdef')

interface WebhookEndpointDto {
	configured: boolean
	endpointId: string | null
	url: string | null
	enabled: boolean
	targetUserId: string | null
	createdAt: string | null
	updatedAt: string | null
	lastReceivedAt: string | null
	lastStatus: 'accepted' | 'duplicate' | 'rejected' | null
	lastRejectedAt: string | null
	lastRejectionReason: string | null
}

interface WebhookEndpointCreatedDto extends WebhookEndpointDto {
	secret: string
}

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seedAgentFixture(role: OrgRole = 'owner') {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId] = [`user-${id}`, `org-${id}`, `agent-${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Ada', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role, createdAt: now })
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Hooky',
		templateId: 'assistant',
		templateVersion: 1,
		createdBy: userId,
	})
	return { userId, orgId, agentId }
}

async function addMemberToOrg(options: { orgId: string; role: OrgRole }) {
	const id = crypto.randomUUID()
	const userId = `user-${id}`
	await db.insert(user).values({ id: userId, name: 'Bob', email: `${id}@example.test` })
	await db.insert(member).values({
		id: `m-${id}`,
		organizationId: options.orgId,
		userId,
		role: options.role,
		createdAt: new Date(),
	})
	return { userId }
}

function apiFor(options: {
	userId: string | null
	webhookKek?: string
	webhookBaseUrl?: string
	now?: () => number
}) {
	return createApi({
		db,
		mode: 'hosted',
		...(options.webhookKek !== undefined && { webhookKek: options.webhookKek }),
		...(options.webhookBaseUrl !== undefined && { webhookBaseUrl: options.webhookBaseUrl }),
		...(options.now && { now: options.now }),
		principal: async () =>
			options.userId
				? {
						user: {
							id: options.userId,
							name: 'Ada',
							email: `${options.userId}@example.test`,
							image: null,
						},
						isPlatformAdmin: async () => false,
					}
				: null,
	})
}

async function callJson<T>(
	api: ReturnType<typeof createApi>,
	method: string,
	path: string,
	body?: Record<string, unknown>,
) {
	const res = await api.handle(
		new Request(`https://hare.test/api/v1${path}`, {
			method,
			...(body !== undefined && {
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
		}),
	)
	return { status: res.status, body: (await res.json()) as T }
}

describe('webhookEndpointUrl and schemas', () => {
	it('builds relative or absolute URLs, strips trailing slashes, and encodes segments', () => {
		expect(webhookEndpointUrl({ agentId: 'ag-1', endpointId: 'ep-1' })).toBe(
			'/hooks/agents/ag-1/ep-1',
		)
		expect(webhookEndpointUrl({ baseUrl: '   ', agentId: 'ag-1', endpointId: 'ep-1' })).toBe(
			'/hooks/agents/ag-1/ep-1',
		)
		expect(
			webhookEndpointUrl({
				baseUrl: '  https://hooks.hare.example///  ',
				agentId: 'ag 1/2',
				endpointId: 'ep?id#3',
			}),
		).toBe('https://hooks.hare.example/hooks/agents/ag%201%2F2/ep%3Fid%233')
	})

	it('validates SetWebhookEnabledBody booleans strictly', () => {
		expect(SetWebhookEnabledBody.safeParse({ enabled: true }).success).toBe(true)
		expect(SetWebhookEnabledBody.safeParse({ enabled: false }).success).toBe(true)
		expect(SetWebhookEnabledBody.safeParse({ enabled: 'true' }).success).toBe(false)
		expect(SetWebhookEnabledBody.safeParse({}).success).toBe(false)
	})
})

describe('webhook endpoint HTTP CRUD and secret encryption', () => {
	it('creates, reads without leaking secret, rotates, toggles enabled, tracks delivery status, and deletes with replay history', async () => {
		const fx = await seedAgentFixture('owner')
		let clock = Date.UTC(2026, 6, 15, 12, 0, 0)
		const api = apiFor({
			userId: fx.userId,
			webhookKek: KEK,
			webhookBaseUrl: 'https://hooks.hare.example/',
			now: () => clock,
		})
		const path = `/orgs/${fx.orgId}/agents/${fx.agentId}/webhook`

		// Unconfigured state
		const initial = await callJson<WebhookEndpointDto>(api, 'GET', path)
		expect(initial).toEqual({
			status: 200,
			body: {
				configured: false,
				endpointId: null,
				url: null,
				enabled: false,
				targetUserId: null,
				createdAt: null,
				updatedAt: null,
				lastReceivedAt: null,
				lastStatus: null,
				lastRejectedAt: null,
				lastRejectionReason: null,
			},
		})
		expect('secret' in initial.body).toBe(false)

		// PATCH before creation -> 404
		const patchMissing = await callJson<{ error: string; message: string }>(api, 'PATCH', path, {
			enabled: false,
		})
		expect(patchMissing).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'Webhook endpoint not found.' },
		})

		// Create endpoint and verify returned secret decrypts from stored ciphertext with org/agent/endpoint AAD.
		const created = await callJson<WebhookEndpointCreatedDto>(api, 'POST', path)
		expect(created.status).toBe(200)
		expect(created.body.configured).toBe(true)
		expect(created.body.enabled).toBe(true)
		expect(created.body.targetUserId).toBe(fx.userId)
		expect(created.body.endpointId).toBeTruthy()
		expect(created.body.url).toBe(
			`https://hooks.hare.example/hooks/agents/${fx.agentId}/${created.body.endpointId}`,
		)
		expect(created.body.createdAt).toBe(new Date(clock).toISOString())
		expect(created.body.updatedAt).toBe(new Date(clock).toISOString())
		expect(created.body.lastReceivedAt).toBeNull()
		expect(created.body.lastStatus).toBeNull()
		expect(created.body.secret.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true)

		const endpointId = created.body.endpointId ?? ''
		const storedAfterCreate = await getWebhookEndpoint(db, fx.agentId)
		expect(storedAfterCreate).not.toBeNull()
		expect(storedAfterCreate?.secretCiphertext).not.toContain(created.body.secret)
		const aad = webhookSecretAad({
			organizationId: fx.orgId,
			agentId: fx.agentId,
			endpointId,
		})
		expect(
			await decryptWebhookSecret({
				kek: KEK,
				ciphertext: storedAfterCreate?.secretCiphertext ?? '',
				iv: storedAfterCreate?.secretIv ?? '',
				aad,
			}),
		).toBe(created.body.secret)
		await expect(
			decryptWebhookSecret({
				kek: KEK,
				ciphertext: storedAfterCreate?.secretCiphertext ?? '',
				iv: storedAfterCreate?.secretIv ?? '',
				aad: webhookSecretAad({
					organizationId: 'other-org',
					agentId: fx.agentId,
					endpointId,
				}),
			}),
		).rejects.toThrow()

		// Record a rejection, then an accepted delivery: GET surfaces both without returning the secret.
		const rejectedAt = new Date(clock + 15_000)
		await updateWebhookEndpointStatus(db, {
			endpointId,
			status: 'rejected',
			reason: 'signature_mismatch',
			receivedAt: rejectedAt,
		})
		const receivedAt = new Date(clock + 30_000)
		await recordWebhookDelivery(db, { endpointId, webhookId: 'msg_replay_1', receivedAt })
		await updateWebhookEndpointStatus(db, { endpointId, status: 'accepted', receivedAt })

		const fetched = await callJson<WebhookEndpointDto>(api, 'GET', path)
		expect(fetched.status).toBe(200)
		expect(fetched.body).toMatchObject({
			configured: true,
			endpointId,
			enabled: true,
			lastStatus: 'accepted',
			lastReceivedAt: receivedAt.toISOString(),
			lastRejectedAt: rejectedAt.toISOString(),
			lastRejectionReason: 'signature_mismatch',
		})
		expect('secret' in fetched.body).toBe(false)

		// Disable endpoint via PATCH.
		clock += 60_000
		const disabled = await callJson<WebhookEndpointDto>(api, 'PATCH', path, { enabled: false })
		expect(disabled.status).toBe(200)
		expect(disabled.body).toMatchObject({
			configured: true,
			endpointId,
			enabled: false,
			updatedAt: new Date(clock).toISOString(),
		})
		expect('secret' in disabled.body).toBe(false)

		// Rotate secret via POST: preserves endpointId, createdAt, and disabled state while minting a new secret.
		clock += 60_000
		const rotated = await callJson<WebhookEndpointCreatedDto>(api, 'POST', path)
		expect(rotated.status).toBe(200)
		expect(rotated.body.endpointId).toBe(endpointId)
		expect(rotated.body.createdAt).toBe(created.body.createdAt)
		expect(rotated.body.updatedAt).toBe(new Date(clock).toISOString())
		expect(rotated.body.enabled).toBe(false)
		expect(rotated.body.secret.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true)
		expect(rotated.body.secret).not.toBe(created.body.secret)

		const storedAfterRotate = await getWebhookEndpoint(db, fx.agentId)
		expect(storedAfterRotate?.secretIv).not.toBe(storedAfterCreate?.secretIv)
		expect(
			await decryptWebhookSecret({
				kek: KEK,
				ciphertext: storedAfterRotate?.secretCiphertext ?? '',
				iv: storedAfterRotate?.secretIv ?? '',
				aad,
			}),
		).toBe(rotated.body.secret)

		// Re-enable via PATCH.
		clock += 60_000
		const reenabled = await callJson<WebhookEndpointDto>(api, 'PATCH', path, { enabled: true })
		expect(reenabled.status).toBe(200)
		expect(reenabled.body.enabled).toBe(true)

		// Delete removes endpoint and cascades replay history; second delete reports deleted: false.
		expect(await hasWebhookDelivery(db, { endpointId, webhookId: 'msg_replay_1' })).toBe(true)
		const deleted1 = await callJson<{ deleted: boolean }>(api, 'DELETE', path)
		expect(deleted1).toEqual({ status: 200, body: { deleted: true } })
		expect(await getWebhookEndpoint(db, fx.agentId)).toBeNull()
		expect(await hasWebhookDelivery(db, { endpointId, webhookId: 'msg_replay_1' })).toBe(false)

		const deleted2 = await callJson<{ deleted: boolean }>(api, 'DELETE', path)
		expect(deleted2).toEqual({ status: 200, body: { deleted: false } })

		const afterDelete = await callJson<WebhookEndpointDto>(api, 'GET', path)
		expect(afterDelete.body.configured).toBe(false)
	})

	it('falls back to request origin when webhookBaseUrl is omitted and refuses creation without WEBHOOK_KEK', async () => {
		const fx = await seedAgentFixture('owner')
		const path = `/orgs/${fx.orgId}/agents/${fx.agentId}/webhook`

		const noKekApi = apiFor({ userId: fx.userId, webhookKek: '   ' })
		expect(await callJson(noKekApi, 'POST', path)).toEqual({
			status: 400,
			body: {
				error: 'BAD_REQUEST',
				message: 'Inbound webhooks are not configured on this deployment (missing WEBHOOK_KEK).',
			},
		})
		// GET does not require WEBHOOK_KEK.
		expect((await callJson<WebhookEndpointDto>(noKekApi, 'GET', path)).status).toBe(200)

		// Without explicit webhookBaseUrl, createApi derives the origin from the incoming request URL.
		const defaultOriginApi = apiFor({ userId: fx.userId, webhookKek: KEK })
		const created = await callJson<WebhookEndpointCreatedDto>(defaultOriginApi, 'POST', path)
		expect(created.status).toBe(200)
		expect(created.body.url).toBe(
			`https://hare.test/hooks/agents/${fx.agentId}/${created.body.endpointId}`,
		)
	})
})

describe('webhook endpoint permissions, validation, and isolation', () => {
	it('enforces 401, member read-only access, admin mutations, cross-org isolation, and 404 for missing agents', async () => {
		const fx = await seedAgentFixture('owner')
		const memberUser = await addMemberToOrg({ orgId: fx.orgId, role: 'member' })
		const adminUser = await addMemberToOrg({ orgId: fx.orgId, role: 'admin' })
		const otherOrgFx = await seedAgentFixture('owner')

		const anonApi = apiFor({ userId: null, webhookKek: KEK })
		const memberApi = apiFor({ userId: memberUser.userId, webhookKek: KEK })
		const adminApi = apiFor({ userId: adminUser.userId, webhookKek: KEK })
		const otherApi = apiFor({ userId: otherOrgFx.userId, webhookKek: KEK })

		const path = `/orgs/${fx.orgId}/agents/${fx.agentId}/webhook`

		// Unauthenticated -> 401
		expect((await callJson(anonApi, 'GET', path)).status).toBe(401)
		expect((await callJson(anonApi, 'POST', path)).status).toBe(401)
		expect((await callJson(anonApi, 'PATCH', path, { enabled: false })).status).toBe(401)
		expect((await callJson(anonApi, 'DELETE', path)).status).toBe(401)

		// Admin can create, toggle, and delete
		const adminCreated = await callJson<WebhookEndpointCreatedDto>(adminApi, 'POST', path)
		expect(adminCreated.status).toBe(200)

		// Invalid PATCH body -> 400
		expect((await callJson(adminApi, 'PATCH', path, { enabled: 'nope' })).status).toBe(400)

		// Member can read but cannot rotate, toggle, or delete
		expect((await callJson(memberApi, 'GET', path)).status).toBe(200)
		expect((await callJson(memberApi, 'POST', path)).status).toBe(403)
		expect((await callJson(memberApi, 'PATCH', path, { enabled: false })).status).toBe(403)
		expect((await callJson(memberApi, 'DELETE', path)).status).toBe(403)

		// Cross-org caller accessing fx.orgId -> 403
		expect((await callJson(otherApi, 'GET', path)).status).toBe(403)
		expect((await callJson(otherApi, 'POST', path)).status).toBe(403)

		// Cross-org caller naming fx.agentId under their own orgId -> 404 (agent does not belong to otherOrg)
		const crossAgentPath = `/orgs/${otherOrgFx.orgId}/agents/${fx.agentId}/webhook`
		for (const [method, body] of [
			['GET', undefined],
			['POST', undefined],
			['PATCH', { enabled: false }],
			['DELETE', undefined],
		] as const) {
			expect(
				await callJson(otherApi, method, crossAgentPath, body ? { ...body } : undefined),
				`cross-org ${method}`,
			).toEqual({
				status: 404,
				body: { error: 'NOT_FOUND', message: 'Agent not found.' },
			})
		}

		// Nonexistent agent inside caller's own org -> 404
		const missingAgentPath = `/orgs/${fx.orgId}/agents/agent-does-not-exist/webhook`
		expect(await callJson(adminApi, 'GET', missingAgentPath)).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'Agent not found.' },
		})
		expect(await callJson(adminApi, 'POST', missingAgentPath)).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'Agent not found.' },
		})
		expect(await callJson(adminApi, 'PATCH', missingAgentPath, { enabled: false })).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'Agent not found.' },
		})
		expect(await callJson(adminApi, 'DELETE', missingAgentPath)).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'Agent not found.' },
		})
	})

	it('rejects direct operation calls missing org context with FORBIDDEN', async () => {
		const principal: Principal = {
			user: { id: 'u-no-org', name: 'Ada', email: 'u@example.test', image: null },
			isPlatformAdmin: async () => false,
		}
		const ctx = { db, principal, webhookKek: KEK }

		await expect(getWebhookEndpointOp.run(ctx, { agentId: 'a1' })).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'Organization required.',
		})
		await expect(createOrRotateWebhookEndpointOp.run(ctx, { agentId: 'a1' })).rejects.toMatchObject(
			{
				status: 'FORBIDDEN',
				message: 'Organization required.',
			},
		)
		await expect(
			setWebhookEndpointEnabledOp.run(ctx, { agentId: 'a1', enabled: false }),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'Organization required.',
		})
		await expect(deleteWebhookEndpointOp.run(ctx, { agentId: 'a1' })).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'Organization required.',
		})
	})
})
