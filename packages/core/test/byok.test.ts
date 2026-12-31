// Per-org BYOK provider key operations over real D1 and Elysia HTTP routes.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, revokeOrgProviderKey } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { orgProviderKeys } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	AddOrgProviderKeyBody,
	addOrgProviderKeyOp,
	checkProviderConnectionOp,
	createApi,
	deleteOrgProviderKeyOp,
	invoke,
	listOrgProviderKeysOp,
	listOrgProviderModelsOp,
	type OrgRole,
	type Principal,
	rotateOrgProviderKeyOp,
	testOrgProviderKeyOp,
} from '../src'
import { newProviderKeyProblem } from '../src/byok'
import type { ProviderFetch } from '../src/byok-endpoint'

const db = createDb(env.DB)
const KEK = btoa('0123456789abcdef0123456789abcdef')
const ALT_KEK = btoa('fedcba9876543210fedcba9876543210')
const CF_GATEWAY_URL =
	'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/default/compat'

interface KeyMetadata {
	id: string
	organizationId: string
	provider: string
	last4: string
	gatewayId: string | null
	baseUrl: string | null
	status: 'active' | 'revoked'
	verifiedAt: string | null
	rotatedAt: string | null
	createdBy: string | null
	createdAt: string
	updatedAt: string
}

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seedOrg(role: OrgRole) {
	const id = crypto.randomUUID()
	const [userId, orgId] = [`user-${id}`, `org-${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Ada', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role, createdAt: now })
	const principal: Principal = {
		user: { id: userId, name: 'Ada', email: `${userId}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
	return { userId, orgId, principal }
}

async function addMemberToOrg(options: { orgId: string; role: OrgRole }) {
	const id = crypto.randomUUID()
	const userId = `user-${id}`
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Bob', email: `${id}@example.test` })
	await db.insert(member).values({
		id: `m-${id}`,
		organizationId: options.orgId,
		userId,
		role: options.role,
		createdAt: now,
	})
	return { userId }
}

function apiFor(options: {
	userId: string | null
	byokKek?: string
	webhookKek?: string
	fetch?: ProviderFetch
}) {
	return createApi({
		db,
		mode: 'hosted',
		...(options.byokKek !== undefined && { byokKek: options.byokKek }),
		...(options.webhookKek !== undefined && { webhookKek: options.webhookKek }),
		...(options.fetch && { fetch: options.fetch }),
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

function makeProviderFetch(
	handler: (url: string, headers: Record<string, string>) => Response | Promise<Response>,
) {
	const calls: Array<{ url: string; headers: Record<string, string> }> = []
	const stub: ProviderFetch = async (url, init) => {
		calls.push({ url, headers: init.headers })
		return handler(url, init.headers)
	}
	return { calls, fetch: stub }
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

describe('newProviderKeyProblem and AddOrgProviderKeyBody validation', () => {
	it('accepts known vendors with only apiKey and custom providers with baseUrl or gatewayId', () => {
		for (const provider of ['anthropic', 'openai', 'google', 'minimax']) {
			expect(
				newProviderKeyProblem({ orgId: 'o1', provider, apiKey: 'sk-valid-secret-1234' }),
			).toBeNull()
		}
		expect(
			newProviderKeyProblem({
				orgId: 'o1',
				provider: 'openrouter',
				apiKey: 'sk-or-secret-1234',
				baseUrl: 'https://openrouter.ai/api/v1',
			}),
		).toBeNull()
		expect(
			newProviderKeyProblem({
				orgId: 'o1',
				provider: 'cfgateway',
				gatewayToken: 'cf-token-12345678',
				baseUrl: CF_GATEWAY_URL,
			}),
		).toBeNull()
		expect(
			newProviderKeyProblem({
				orgId: 'o1',
				provider: 'my-gateway',
				apiKey: 'sk-gw-secret-1234',
				gatewayId: 'deploy-gw',
			}),
		).toBeNull()
	})

	it('rejects invalid provider names, missing credentials, non-CF gateway tokens, and missing endpoints', () => {
		expect(
			newProviderKeyProblem({ orgId: 'o1', provider: 'OpenAI', apiKey: 'sk-secret-1234' }),
		).toMatch(/lowercase/)
		expect(
			newProviderKeyProblem({ orgId: 'o1', provider: 'dynamic', apiKey: 'sk-secret-1234' }),
		).toBe('"dynamic" is reserved. Choose another name.')
		expect(
			newProviderKeyProblem({ orgId: 'o1', provider: 'custom-acme', apiKey: 'sk-secret-1234' }),
		).toMatch(/Save it as "acme"/)

		expect(newProviderKeyProblem({ orgId: 'o1', provider: 'openai' })).toBe(
			'Enter a provider key or a gateway token.',
		)
		expect(
			newProviderKeyProblem({
				orgId: 'o1',
				provider: 'cfgateway',
				gatewayToken: 'cf-token-12345678',
				baseUrl: 'https://openrouter.ai/api/v1',
			}),
		).toBe('A gateway token needs the base URL of a Cloudflare AI Gateway.')
		expect(newProviderKeyProblem({ orgId: 'o1', provider: 'acme', apiKey: 'sk-secret-1234' })).toBe(
			'A provider of your own needs a base URL: the endpoint of your gateway.',
		)
	})

	it('rejects multiline secrets and malformed baseUrl values in AddOrgProviderKeyBody', () => {
		expect(AddOrgProviderKeyBody.safeParse({ apiKey: 'sk-line1\nline2' }).success).toBe(false)
		expect(AddOrgProviderKeyBody.safeParse({ apiKey: 'sk-line1\rline2' }).success).toBe(false)
		expect(AddOrgProviderKeyBody.safeParse({ gatewayToken: 'tok-1\ntok-2' }).success).toBe(false)
		expect(
			AddOrgProviderKeyBody.safeParse({ apiKey: 'sk-valid-1234', baseUrl: 'not-a-url' }).success,
		).toBe(false)
		expect(
			AddOrgProviderKeyBody.safeParse({
				apiKey: '  sk-valid-1234  ',
				baseUrl: 'https://gw.example.com/v1',
			}).success,
		).toBe(true)
	})
})

describe('BYOK provider key HTTP CRUD and rotation', () => {
	it('adds, lists, replaces, rotates, and deletes provider keys without ever returning plaintext', async () => {
		const fx = await seedOrg('owner')
		const api = apiFor({ userId: fx.userId, byokKek: KEK })
		const secret1 = 'sk-openai-plaintext-1111'
		const secret2 = 'sk-openai-rotated-2222'
		const gwToken = 'cf-gateway-token-9999'

		const empty = await callJson<KeyMetadata[]>(api, 'GET', `/orgs/${fx.orgId}/provider-keys`)
		expect(empty).toEqual({ status: 200, body: [] })

		const added = await callJson<KeyMetadata>(
			api,
			'PUT',
			`/orgs/${fx.orgId}/provider-keys/openai`,
			{ apiKey: secret1 },
		)
		expect(added.status).toBe(200)
		expect(added.body).toMatchObject({
			organizationId: fx.orgId,
			provider: 'openai',
			last4: '1111',
			gatewayId: null,
			baseUrl: null,
			status: 'active',
			verifiedAt: null,
			rotatedAt: null,
			createdBy: fx.userId,
		})
		expect(JSON.stringify(added.body)).not.toContain(secret1)

		// Stored D1 row must be encrypted and never contain the plaintext key.
		const [stored] = await db
			.select()
			.from(orgProviderKeys)
			.where(
				and(eq(orgProviderKeys.organizationId, fx.orgId), eq(orgProviderKeys.provider, 'openai')),
			)
		expect(stored?.ciphertext).toBeTruthy()
		expect(stored?.ciphertext).not.toContain(secret1)

		// Save a Cloudflare AI Gateway key using gatewayToken only.
		const gwAdded = await callJson<KeyMetadata>(
			api,
			'PUT',
			`/orgs/${fx.orgId}/provider-keys/cfgateway`,
			{ gatewayToken: gwToken, baseUrl: CF_GATEWAY_URL },
		)
		expect(gwAdded.status).toBe(200)
		expect(gwAdded.body).toMatchObject({
			provider: 'cfgateway',
			last4: '9999',
			baseUrl: CF_GATEWAY_URL,
			status: 'active',
		})
		expect(JSON.stringify(gwAdded.body)).not.toContain(gwToken)

		// Listing returns keys sorted alphabetically by provider with masked metadata only.
		const listed = await callJson<KeyMetadata[]>(api, 'GET', `/orgs/${fx.orgId}/provider-keys`)
		expect(listed.status).toBe(200)
		expect(listed.body.map((k) => k.provider)).toEqual(['cfgateway', 'openai'])
		expect(JSON.stringify(listed.body)).not.toContain(secret1)
		expect(JSON.stringify(listed.body)).not.toContain(gwToken)

		// Rotating updates last4, stamps rotatedAt, and preserves gateway config when omitted.
		const rotated = await callJson<KeyMetadata>(
			api,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/openai/rotate`,
			{ apiKey: secret2, gatewayId: 'team-gw' },
		)
		expect(rotated.status).toBe(200)
		expect(rotated.body).toMatchObject({
			provider: 'openai',
			last4: '2222',
			gatewayId: 'team-gw',
			status: 'active',
			verifiedAt: null,
		})
		expect(rotated.body.rotatedAt).not.toBeNull()
		expect(JSON.stringify(rotated.body)).not.toContain(secret2)

		// Rotating a gatewayToken key while replacing baseUrl with a non-CF URL is refused.
		const badGwRotate = await callJson<{ error: string; message: string }>(
			api,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/cfgateway/rotate`,
			{ gatewayToken: 'cf-new-token-8888', baseUrl: 'https://other.example.com/v1' },
		)
		expect(badGwRotate).toEqual({
			status: 400,
			body: {
				error: 'BAD_REQUEST',
				message: 'A gateway token needs the base URL of a Cloudflare AI Gateway.',
			},
		})

		// Rotating a missing provider returns 404 (even when credentials would fail validation).
		const missingRotate = await callJson<{ error: string; message: string }>(
			api,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/anthropic/rotate`,
			{ apiKey: 'sk-ant-secret-1234' },
		)
		expect(missingRotate).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'No BYOK key for anthropic to rotate' },
		})
		const missingInvalidRotate = await callJson<{ error: string; message: string }>(
			api,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/anthropic/rotate`,
			{},
		)
		expect(missingInvalidRotate).toEqual({
			status: 404,
			body: { error: 'NOT_FOUND', message: 'No BYOK key for anthropic to rotate' },
		})

		// Deleting removes the key; a second delete reports deleted: false.
		const del1 = await callJson<{ provider: string; deleted: boolean }>(
			api,
			'DELETE',
			`/orgs/${fx.orgId}/provider-keys/openai`,
		)
		expect(del1).toEqual({ status: 200, body: { provider: 'openai', deleted: true } })

		const del2 = await callJson<{ provider: string; deleted: boolean }>(
			api,
			'DELETE',
			`/orgs/${fx.orgId}/provider-keys/openai`,
		)
		expect(del2).toEqual({ status: 200, body: { provider: 'openai', deleted: false } })

		const afterDelete = await callJson<KeyMetadata[]>(api, 'GET', `/orgs/${fx.orgId}/provider-keys`)
		expect(afterDelete.body.map((k) => k.provider)).toEqual(['cfgateway'])
	})

	it('strips rejected multiline secret values from validation error responses', async () => {
		const fx = await seedOrg('owner')
		const api = apiFor({ userId: fx.userId, byokKek: KEK })
		const leakedCandidate = 'sk-super-secret\nsecond-line'

		const res = await callJson<{ error: string; message: string }>(
			api,
			'PUT',
			`/orgs/${fx.orgId}/provider-keys/openai`,
			{ apiKey: leakedCandidate },
		)
		expect(res.status).toBe(400)
		expect(res.body.error).toBe('BAD_REQUEST')
		expect(JSON.stringify(res.body)).not.toContain('sk-super-secret')
	})

	it('falls back to webhookKek when byokKek is omitted and fails closed when neither is set', async () => {
		const fx = await seedOrg('owner')
		const fallbackApi = apiFor({ userId: fx.userId, webhookKek: KEK })

		const added = await callJson<KeyMetadata>(
			fallbackApi,
			'PUT',
			`/orgs/${fx.orgId}/provider-keys/openai`,
			{ apiKey: 'sk-fallback-kek-7777' },
		)
		expect(added.status).toBe(200)
		expect(added.body.last4).toBe('7777')

		const noKekApi = apiFor({ userId: fx.userId, byokKek: '   ', webhookKek: '' })
		for (const [method, path, body] of [
			['PUT', `/orgs/${fx.orgId}/provider-keys/anthropic`, { apiKey: 'sk-ant-secret-1234' }],
			['POST', `/orgs/${fx.orgId}/provider-keys/openai/rotate`, { apiKey: 'sk-openai-new-8888' }],
			['POST', `/orgs/${fx.orgId}/provider-keys/openai/test`, undefined],
			['GET', `/orgs/${fx.orgId}/provider-keys/openai/models`, undefined],
		] as const) {
			const res = await callJson<{ error: string; message: string }>(
				noKekApi,
				method,
				path,
				body ? { ...body } : undefined,
			)
			expect(res, `${method} ${path}`).toEqual({
				status: 400,
				body: {
					error: 'BAD_REQUEST',
					message: 'BYOK keys are not configured on this deployment (missing BYOK_KEK).',
				},
			})
		}
	})
})

describe('BYOK connection checks, stored key tests, and live model listing', () => {
	it('checks a provider connection before saving without persisting anything', async () => {
		const fx = await seedOrg('owner')
		const okStub = makeProviderFetch(() => new Response('{}', { status: 200 }))
		const okApi = apiFor({ userId: fx.userId, fetch: okStub.fetch })

		const valid = await callJson<{ ok: boolean }>(
			okApi,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/anthropic/check`,
			{ apiKey: 'sk-ant-check-12345' },
		)
		expect(valid).toEqual({ status: 200, body: { ok: true } })
		expect(okStub.calls).toHaveLength(1)
		expect(okStub.calls[0]?.headers['x-api-key']).toBe('sk-ant-check-12345')

		// Nothing was stored by checkProviderConnection.
		const listed = await callJson<KeyMetadata[]>(okApi, 'GET', `/orgs/${fx.orgId}/provider-keys`)
		expect(listed.body).toEqual([])

		// Refused credentials return ok: false without echoing the key.
		const deniedApi = apiFor({
			userId: fx.userId,
			fetch: makeProviderFetch(() => new Response('{}', { status: 401 })).fetch,
		})
		const denied = await callJson<{ ok: boolean; reason?: string; detail?: string }>(
			deniedApi,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/openai/check`,
			{ apiKey: 'sk-refused-secret-9999' },
		)
		expect(denied).toEqual({
			status: 200,
			body: {
				ok: false,
				reason: 'invalid',
				detail: 'api.openai.com refused the key (HTTP 401).',
			},
		})
		expect(JSON.stringify(denied.body)).not.toContain('sk-refused-secret-9999')

		// Invalid input fails 400 before invoking fetch.
		const unused = makeProviderFetch(() => new Response('{}', { status: 200 }))
		const badApi = apiFor({ userId: fx.userId, fetch: unused.fetch })
		const bad = await callJson<{ error: string; message: string }>(
			badApi,
			'POST',
			`/orgs/${fx.orgId}/provider-keys/customgw/check`,
			{ apiKey: 'sk-custom-123456' },
		)
		expect(bad.status).toBe(400)
		expect(unused.calls).toHaveLength(0)
	})

	it('tests stored keys across valid, unreachable, invalid, revoked, missing, and wrong-KEK states', async () => {
		const fx = await seedOrg('owner')
		let nextStatus = 200
		const stub = makeProviderFetch(() => new Response('{}', { status: nextStatus }))
		const api = apiFor({ userId: fx.userId, byokKek: KEK, fetch: stub.fetch })

		// Missing key
		expect(await callJson(api, 'POST', `/orgs/${fx.orgId}/provider-keys/openai/test`)).toEqual({
			status: 200,
			body: { ok: false, reason: 'missing' },
		})

		// Save key, then test with 200 -> stamps verifiedAt
		await callJson(api, 'PUT', `/orgs/${fx.orgId}/provider-keys/openai`, {
			apiKey: 'sk-openai-live-5555',
		})
		expect(await callJson(api, 'POST', `/orgs/${fx.orgId}/provider-keys/openai/test`)).toEqual({
			status: 200,
			body: { ok: true },
		})
		expect(stub.calls[0]?.headers.authorization).toBe('Bearer sk-openai-live-5555')

		const afterValid = await callJson<KeyMetadata[]>(api, 'GET', `/orgs/${fx.orgId}/provider-keys`)
		const verifiedAt = afterValid.body[0]?.verifiedAt
		expect(verifiedAt).not.toBeNull()

		// 503 unreachable leaves verifiedAt intact
		nextStatus = 503
		expect(await callJson(api, 'POST', `/orgs/${fx.orgId}/provider-keys/openai/test`)).toEqual({
			status: 200,
			body: {
				ok: false,
				reason: 'unreachable',
				detail: 'api.openai.com answered HTTP 503.',
			},
		})
		const afterUnreachable = await callJson<KeyMetadata[]>(
			api,
			'GET',
			`/orgs/${fx.orgId}/provider-keys`,
		)
		expect(afterUnreachable.body[0]?.verifiedAt).toBe(verifiedAt)

		// 401 invalid clears verifiedAt
		nextStatus = 401
		expect(await callJson(api, 'POST', `/orgs/${fx.orgId}/provider-keys/openai/test`)).toEqual({
			status: 200,
			body: {
				ok: false,
				reason: 'invalid',
				detail: 'api.openai.com refused the key (HTTP 401).',
			},
		})
		const afterInvalid = await callJson<KeyMetadata[]>(
			api,
			'GET',
			`/orgs/${fx.orgId}/provider-keys`,
		)
		expect(afterInvalid.body[0]?.verifiedAt).toBeNull()

		// Wrong KEK fails decryption cleanly
		const wrongKekApi = apiFor({ userId: fx.userId, byokKek: ALT_KEK, fetch: stub.fetch })
		expect(
			await callJson(wrongKekApi, 'POST', `/orgs/${fx.orgId}/provider-keys/openai/test`),
		).toEqual({ status: 200, body: { ok: false, reason: 'decrypt_failed' } })

		// Revoked key returns revoked without calling provider
		await revokeOrgProviderKey(db, { organizationId: fx.orgId, provider: 'openai' })
		expect(await callJson(api, 'POST', `/orgs/${fx.orgId}/provider-keys/openai/test`)).toEqual({
			status: 200,
			body: { ok: false, reason: 'revoked' },
		})
	})

	it('lists live provider models for active keys and reports missing, revoked, or undecryptable keys', async () => {
		const fx = await seedOrg('owner')
		const stub = makeProviderFetch(() =>
			Response.json({
				data: [{ id: 'chat-alpha' }, { id: 'chat-beta', display_name: 'Chat Beta' }],
			}),
		)
		const api = apiFor({ userId: fx.userId, byokKek: KEK, fetch: stub.fetch })

		// Missing key
		expect(await callJson(api, 'GET', `/orgs/${fx.orgId}/provider-keys/openai/models`)).toEqual({
			status: 200,
			body: { models: [], detail: 'The openai key is missing.' },
		})

		// Active key returns parsed models, newest version first
		await callJson(api, 'PUT', `/orgs/${fx.orgId}/provider-keys/openai`, {
			apiKey: 'sk-openai-models-3333',
		})
		expect(await callJson(api, 'GET', `/orgs/${fx.orgId}/provider-keys/openai/models`)).toEqual({
			status: 200,
			body: {
				models: [
					{ id: 'openai/chat-beta', label: 'Chat Beta' },
					{ id: 'openai/chat-alpha', label: 'chat-alpha' },
				],
				detail: null,
			},
		})
		expect(stub.calls[0]?.headers.authorization).toBe('Bearer sk-openai-models-3333')

		// Wrong KEK reports invalid
		const wrongKekApi = apiFor({ userId: fx.userId, byokKek: ALT_KEK, fetch: stub.fetch })
		expect(
			await callJson(wrongKekApi, 'GET', `/orgs/${fx.orgId}/provider-keys/openai/models`),
		).toEqual({
			status: 200,
			body: { models: [], detail: 'The openai key is invalid.' },
		})

		// Revoked key reports revoked
		await revokeOrgProviderKey(db, { organizationId: fx.orgId, provider: 'openai' })
		expect(await callJson(api, 'GET', `/orgs/${fx.orgId}/provider-keys/openai/models`)).toEqual({
			status: 200,
			body: { models: [], detail: 'The openai key is revoked.' },
		})
	})
})

describe('BYOK permissions, auth, and cross-org isolation', () => {
	it('enforces unauthenticated 401, member read-only access, admin mutations, and cross-org isolation', async () => {
		const ownerFx = await seedOrg('owner')
		const memberUser = await addMemberToOrg({ orgId: ownerFx.orgId, role: 'member' })
		const adminUser = await addMemberToOrg({ orgId: ownerFx.orgId, role: 'admin' })
		const otherOrgFx = await seedOrg('owner')
		const okFetch = makeProviderFetch(() => Response.json({ data: [{ id: 'model-one' }] })).fetch

		const anonApi = apiFor({ userId: null, byokKek: KEK, fetch: okFetch })
		const memberApi = apiFor({ userId: memberUser.userId, byokKek: KEK, fetch: okFetch })
		const adminApi = apiFor({ userId: adminUser.userId, byokKek: KEK, fetch: okFetch })
		const otherOrgApi = apiFor({ userId: otherOrgFx.userId, byokKek: KEK, fetch: okFetch })

		// Unauthenticated -> 401
		expect((await callJson(anonApi, 'GET', `/orgs/${ownerFx.orgId}/provider-keys`)).status).toBe(
			401,
		)
		expect(
			(
				await callJson(anonApi, 'PUT', `/orgs/${ownerFx.orgId}/provider-keys/openai`, {
					apiKey: 'sk-anon-123456',
				})
			).status,
		).toBe(401)

		// Admin can create keys
		expect(
			(
				await callJson(adminApi, 'PUT', `/orgs/${ownerFx.orgId}/provider-keys/openai`, {
					apiKey: 'sk-admin-key-6666',
				})
			).status,
		).toBe(200)

		// Member can list keys and list live models, but cannot add, rotate, test, check, or delete
		expect((await callJson(memberApi, 'GET', `/orgs/${ownerFx.orgId}/provider-keys`)).status).toBe(
			200,
		)
		expect(
			(await callJson(memberApi, 'GET', `/orgs/${ownerFx.orgId}/provider-keys/openai/models`))
				.status,
		).toBe(200)

		expect(
			(
				await callJson(memberApi, 'PUT', `/orgs/${ownerFx.orgId}/provider-keys/anthropic`, {
					apiKey: 'sk-ant-12345678',
				})
			).status,
		).toBe(403)
		expect(
			(
				await callJson(memberApi, 'POST', `/orgs/${ownerFx.orgId}/provider-keys/openai/rotate`, {
					apiKey: 'sk-openai-rotate-1234',
				})
			).status,
		).toBe(403)
		expect(
			(await callJson(memberApi, 'POST', `/orgs/${ownerFx.orgId}/provider-keys/openai/test`))
				.status,
		).toBe(403)
		expect(
			(
				await callJson(memberApi, 'POST', `/orgs/${ownerFx.orgId}/provider-keys/openai/check`, {
					apiKey: 'sk-openai-check-1234',
				})
			).status,
		).toBe(403)
		expect(
			(await callJson(memberApi, 'DELETE', `/orgs/${ownerFx.orgId}/provider-keys/openai`)).status,
		).toBe(403)

		// Cross-org caller is refused 403
		expect(
			(await callJson(otherOrgApi, 'GET', `/orgs/${ownerFx.orgId}/provider-keys`)).status,
		).toBe(403)
		expect(
			(await callJson(otherOrgApi, 'DELETE', `/orgs/${ownerFx.orgId}/provider-keys/openai`)).status,
		).toBe(403)
	})

	it('refuses orgId mismatch between authorized org and operation input', async () => {
		const fx = await seedOrg('owner')
		const other = await seedOrg('owner')
		const deps = { db, byokKek: KEK }

		await expect(
			invoke(listOrgProviderKeysOp, deps, fx.principal, { orgId: other.orgId }, fx.orgId),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })

		await expect(
			invoke(
				addOrgProviderKeyOp,
				deps,
				fx.principal,
				{ orgId: other.orgId, provider: 'openai', apiKey: 'sk-mismatch-1234' },
				fx.orgId,
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })

		await expect(
			invoke(
				rotateOrgProviderKeyOp,
				deps,
				fx.principal,
				{ orgId: other.orgId, provider: 'openai', apiKey: 'sk-mismatch-1234' },
				fx.orgId,
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })

		await expect(
			invoke(
				testOrgProviderKeyOp,
				deps,
				fx.principal,
				{ orgId: other.orgId, provider: 'openai' },
				fx.orgId,
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })

		await expect(
			invoke(
				checkProviderConnectionOp,
				deps,
				fx.principal,
				{ orgId: other.orgId, provider: 'openai', apiKey: 'sk-mismatch-1234' },
				fx.orgId,
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })

		await expect(
			invoke(
				listOrgProviderModelsOp,
				deps,
				fx.principal,
				{ orgId: other.orgId, provider: 'openai' },
				fx.orgId,
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })

		await expect(
			invoke(
				deleteOrgProviderKeyOp,
				deps,
				fx.principal,
				{ orgId: other.orgId, provider: 'openai' },
				fx.orgId,
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN', message: 'Organization mismatch.' })
	})
})
