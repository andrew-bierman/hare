import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import * as core from '@hare/core'
import {
	authorize,
	createApi,
	createConnectTokenOp,
	defineOperation,
	getLandingDataOp,
	getMeOp,
	getSignInConfigOp,
	invoke,
	listAdminOrgsOp,
	listAgentsOp,
	type Operation,
	OperationError,
} from '@hare/core'
import { createDb } from '@hare/data'
import { CONNECT_AUDIENCE } from '@hare/data/connect'
import { agents, orgBilling } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isAppleConfigured } from '../src/lib/apple-config'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function ownerWithAgent(email: string, balanceMicroUsd = 1_000_000) {
	const owner = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: owner.headers })
	const agentId = `agent-${crypto.randomUUID()}`
	await db
		.insert(agents)
		.values({ id: agentId, organizationId, name: 'Helper', templateId: 'assistant' })
	await db
		.update(orgBilling)
		.set({ balanceMicroUsd })
		.where(eq(orgBilling.organizationId, organizationId))
	return { ...owner, organizationId, agentId }
}

function cookieHeaders(headers: Headers, extra?: Record<string, string>) {
	const out = new Headers(extra)
	const cookie = headers.get('cookie')
	if (cookie) out.set('cookie', cookie)
	return out
}

describe('public permission kind', () => {
	const publicPing = defineOperation({
		name: 'publicPing',
		summary: 'Public ping',
		permission: { kind: 'public' },
		mutates: false,
		http: { method: 'GET', path: '/ping' },
		input: z.void().or(z.undefined()),
		output: z.object({ ok: z.boolean(), signedIn: z.boolean() }),
		run: async (ctx) => ({ ok: true, signedIn: ctx.principal !== null }),
	})

	it('allows public ops with no principal', async () => {
		expect(await authorize({ db }, null, { kind: 'public' })).toEqual({ principal: null })
		expect(await invoke(publicPing, { db }, null, undefined)).toEqual({
			ok: true,
			signedIn: false,
		})
	})

	it('keeps user, org, and platformAdmin ops returning 401/403 without access', async () => {
		await expect(invoke(getMeOp, { db }, null, undefined)).rejects.toMatchObject({
			httpStatus: 401,
		})
		await expect(
			invoke(createConnectTokenOp, { db }, null, { agentId: 'a' }),
		).rejects.toMatchObject({
			httpStatus: 401,
		})
		await expect(invoke(listAgentsOp, { db }, null, undefined, 'org-1')).rejects.toMatchObject({
			httpStatus: 401,
		})
		await expect(invoke(listAdminOrgsOp, { db }, null, undefined)).rejects.toMatchObject({
			httpStatus: 401,
		})

		const nonAdmin = {
			user: { id: 'no-such-user', name: 'Nobody', email: 'nobody@example.com', image: null },
			isPlatformAdmin: async () => false,
		}
		await expect(invoke(listAgentsOp, { db }, nonAdmin, undefined, 'org-1')).rejects.toMatchObject({
			httpStatus: 403,
		})
		await expect(invoke(listAdminOrgsOp, { db }, nonAdmin, undefined)).rejects.toMatchObject({
			httpStatus: 403,
		})
	})
})

describe('session, landing, sign-in config, and connect-token routes', () => {
	it('serves /api/v1/landing without a session', async () => {
		const res = await exports.default.fetch('https://hare.test/api/v1/landing')
		expect(res.status).toBe(200)
		const body = await res.json<{ launched: boolean }>()
		expect(typeof body.launched).toBe('boolean')

		const direct = await invoke(getLandingDataOp, { db, launched: false }, null, undefined)
		expect(direct).toEqual({ launched: false })
	})

	it('serves /api/v1/sign-in-config without a session and exposes no secrets', async () => {
		const res = await exports.default.fetch('https://hare.test/api/v1/sign-in-config')
		expect(res.status).toBe(200)
		const body = await res.json<Record<string, unknown>>()
		expect(Object.keys(body).sort()).toEqual([
			'appleConfigured',
			'emailLinkEnabled',
			'emailLinkMinutes',
			'emailPasswordEnabled',
			'githubConfigured',
			'mode',
		])
		expect(typeof body.githubConfigured).toBe('boolean')
		expect(typeof body.appleConfigured).toBe('boolean')
		expect(body.appleConfigured).toBe(false)
		expect(typeof body.emailPasswordEnabled).toBe('boolean')
		expect(['hosted', 'self']).toContain(body.mode)

		const direct = await invoke(
			getSignInConfigOp,
			{
				db,
				signInConfig: {
					mode: 'hosted',
					githubConfigured: true,
					appleConfigured: true,
					emailPasswordEnabled: false,
				},
			},
			null,
			undefined,
		)
		expect(direct).toEqual({
			mode: 'hosted',
			githubConfigured: true,
			appleConfigured: true,
			emailPasswordEnabled: false,
			emailLinkEnabled: false,
			emailLinkMinutes: 10,
		})

		const fallback = await invoke(getSignInConfigOp, { db, mode: 'self' }, null, undefined)
		expect(fallback).toEqual({
			mode: 'self',
			githubConfigured: false,
			appleConfigured: false,
			emailPasswordEnabled: true,
			emailLinkEnabled: false,
			emailLinkMinutes: 10,
		})
	})

	it('computes appleConfigured from Apple sign-in env branches', () => {
		// False without a client id, or without any usable credential.
		expect(isAppleConfigured({})).toBe(false)
		expect(isAppleConfigured({ APPLE_CLIENT_ID: 'apple-client' })).toBe(false)
		expect(isAppleConfigured({ APPLE_CLIENT_SECRET: 'apple-secret' })).toBe(false)
		expect(
			isAppleConfigured({
				APPLE_TEAM_ID: 'team',
				APPLE_KEY_ID: 'key',
				APPLE_PRIVATE_KEY: 'private-key',
			}),
		).toBe(false)

		// SECRET-only branch: client id + pre-generated client secret.
		expect(
			isAppleConfigured({
				APPLE_CLIENT_ID: 'apple-client',
				APPLE_CLIENT_SECRET: 'apple-secret',
			}),
		).toBe(true)

		// TEAM_ID + KEY_ID + PRIVATE_KEY branch: client id + signed client secret inputs.
		expect(
			isAppleConfigured({
				APPLE_CLIENT_ID: 'apple-client',
				APPLE_TEAM_ID: 'team',
				APPLE_KEY_ID: 'key',
				APPLE_PRIVATE_KEY: 'private-key',
			}),
		).toBe(true)

		// Whitespace-only values are treated as unset, matching createAuth's trimmed env checks.
		expect(
			isAppleConfigured({
				APPLE_CLIENT_ID: 'apple-client',
				APPLE_CLIENT_SECRET: '   ',
				APPLE_TEAM_ID: 'team',
				APPLE_KEY_ID: 'key',
				APPLE_PRIVATE_KEY: '  ',
			}),
		).toBe(false)
		expect(isAppleConfigured({ APPLE_CLIENT_ID: '   ', APPLE_CLIENT_SECRET: 'apple-secret' })).toBe(
			false,
		)

		// Any missing piece of the trio leaves Apple unconfigured (unless a secret is set).
		expect(
			isAppleConfigured({
				APPLE_CLIENT_ID: 'apple-client',
				APPLE_TEAM_ID: 'team',
				APPLE_KEY_ID: 'key',
			}),
		).toBe(false)
		expect(
			isAppleConfigured({
				APPLE_CLIENT_ID: 'apple-client',
				APPLE_TEAM_ID: 'team',
				APPLE_PRIVATE_KEY: 'private-key',
			}),
		).toBe(false)
		expect(
			isAppleConfigured({
				APPLE_CLIENT_ID: 'apple-client',
				APPLE_KEY_ID: 'key',
				APPLE_PRIVATE_KEY: 'private-key',
			}),
		).toBe(false)
	})

	it('returns 401 for /api/v1/me without a session and user info with a session', async () => {
		const unauth = await exports.default.fetch('https://hare.test/api/v1/me')
		expect(unauth.status).toBe(401)

		const { user, headers, organizationId } = await ownerWithAgent('me-op@example.com')
		const res = await exports.default.fetch('https://hare.test/api/v1/me', {
			headers: cookieHeaders(headers),
		})
		expect(res.status).toBe(200)
		const body = await res.json<{
			user: { id: string }
			orgs: Array<{ id: string; role: string }>
			activeOrganizationId: string | null
			isPlatformAdmin: boolean
		}>()
		expect(body.user.id).toBe(user.id)
		expect(body.orgs).toEqual([expect.objectContaining({ id: organizationId, role: 'owner' })])
		expect(body.activeOrganizationId).toBe(organizationId)
		expect(typeof body.isPlatformAdmin).toBe('boolean')
	})

	it('guards /api/v1/agents/:agentId/connect-token by session and org membership', async () => {
		const unauth = await exports.default.fetch(
			'https://hare.test/api/v1/agents/agent-missing/connect-token',
			{ method: 'POST', headers: { origin: 'https://hare.test' } },
		)
		expect(unauth.status).toBe(401)

		const owner = await ownerWithAgent('ct-owner@example.com')
		const stranger = await signUp('ct-stranger@example.com')

		const crossOrg = await exports.default.fetch(
			`https://hare.test/api/v1/agents/${owner.agentId}/connect-token`,
			{
				method: 'POST',
				headers: cookieHeaders(stranger.headers, { origin: 'https://hare.test' }),
			},
		)
		expect([403, 404]).toContain(crossOrg.status)

		const ok = await exports.default.fetch(
			`https://hare.test/api/v1/agents/${owner.agentId}/connect-token`,
			{
				method: 'POST',
				headers: cookieHeaders(owner.headers, { origin: 'https://hare.test' }),
			},
		)
		expect(ok.status).toBe(200)
		const issued = await ok.json<{ token: string; agent: string; name: string }>()
		expect(issued.agent).toBe('hare-chat')
		expect(issued.name).toBe(`${owner.agentId}.${owner.user.id}`)

		const jwks = createLocalJWKSet(
			await (await exports.default.fetch('https://hare.test/api/auth/jwks')).json<JSONWebKeySet>(),
		)
		const { payload } = await jwtVerify(issued.token, jwks, {
			issuer: 'https://hare.test',
			audience: CONNECT_AUDIENCE,
		})
		expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(300)
		expect(payload.oid).toBe(owner.organizationId)
	})

	it('does not call principal() on public routes when Authorization header is invalid', async () => {
		let principalCalled = false
		const app = createApi({
			db,
			launched: false,
			signInConfig: {
				mode: 'hosted',
				githubConfigured: false,
				appleConfigured: false,
				emailPasswordEnabled: false,
			},
			principal: async () => {
				principalCalled = true
				throw new OperationError('UNAUTHORIZED', 'Bad token.')
			},
		})
		const res = await app.fetch(
			new Request('https://hare.test/api/v1/sign-in-config', {
				headers: { authorization: 'Bearer invalid-token' },
			}),
		)
		expect(res.status).toBe(200)
		expect(principalCalled).toBe(false)
	})
})

describe('OpenAPI coverage', () => {
	it('includes every operation exported from @hare/core in the OpenAPI document', async () => {
		const res = await exports.default.fetch('https://hare.test/api/v1/openapi/json')
		expect(res.status).toBe(200)
		const spec = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()
		const operationIds = new Set<string>()
		for (const methods of Object.values(spec.paths ?? {})) {
			for (const op of Object.values(methods)) {
				if (op?.operationId) operationIds.add(op.operationId)
			}
		}

		const exportedOps = (Object.values(core) as unknown[]).filter(
			(value): value is Operation =>
				value !== null &&
				typeof value === 'object' &&
				'name' in value &&
				'permission' in value &&
				'run' in value &&
				typeof (value as { run: unknown }).run === 'function',
		)
		expect(exportedOps.length).toBeGreaterThan(0)

		const missing = exportedOps.filter((op) => !operationIds.has(op.name)).map((op) => op.name)
		expect(missing).toEqual([])
	})
})
