import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createAgentOp, invoke } from '@hare/core'
import { createDb } from '@hare/data'
import {
	account,
	member,
	oauthAccessToken,
	oauthConsent,
	oauthRefreshToken,
	organization,
	session,
	user as userTable,
} from '@hare/data/auth-schema'
import {
	agents,
	agentVersions,
	ledgerEntries,
	modelCatalog,
	orgBilling,
	reconcileRuns,
} from '@hare/data/schema'
import {
	apiV1AgentDefinition,
	apiV1Agents,
	apiV1Catalog,
	apiV1ConnectToken,
	apiV1Error,
	apiV1Me,
	apiV1SaveVersion,
} from '@hare/definition'
import { eq } from 'drizzle-orm'
import { decodeJwt } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { NATIVE_CLIENT } from '../src/lib/auth'
import { requireMember } from '../src/lib/auth-guards'
import { issueConnectToken } from '../src/lib/connect-token'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const CHAT_MODEL = '@cf/test/priced-tools'
const EFFORT_MODEL = '@cf/test/thinks'
const TTS_MODEL = '@cf/test/aura'
const STT_MODEL = '@cf/test/flux'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	const fetchedAt = new Date()
	const price = { input: 100_000, cachedInput: 10_000, output: 300_000 }
	await db.insert(modelCatalog).values([
		{
			id: CHAT_MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Priced',
			price,
			contextWindow: 128_000,
			functionCalling: true,
			fetchedAt,
		},
		{
			id: EFFORT_MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Thinks',
			price,
			contextWindow: 128_000,
			functionCalling: true,
			efforts: ['none', 'low', 'high'],
			fetchedAt,
		},
		{
			id: '@cf/test/unpriced',
			kind: 'chat',
			source: 'workers-ai',
			label: 'Unpriced',
			functionCalling: true,
			fetchedAt,
		},
		{
			id: '@cf/test/no-tools',
			kind: 'chat',
			source: 'workers-ai',
			label: 'No tools',
			price,
			fetchedAt,
		},
		{
			id: TTS_MODEL,
			kind: 'tts',
			source: 'workers-ai',
			label: 'Aura',
			price: { 'per 1k characters': 15_000 },
			voices: ['asteria', 'luna'],
			fetchedAt,
		},
		{
			id: STT_MODEL,
			kind: 'stt',
			source: 'workers-ai',
			label: 'Flux',
			price: { 'per audio minute': 7_700 },
			fetchedAt,
		},
	])
})

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')

async function pkce() {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
	const challenge = base64url(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
	)
	return { verifier, challenge }
}

function authorizeURL(challenge: string, extra: Record<string, string> = {}) {
	return `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
		client_id: NATIVE_CLIENT.clientId,
		response_type: 'code',
		redirect_uri: NATIVE_CLIENT.redirectUri,
		scope: NATIVE_CLIENT.scopes.join(' '),
		state: 'state-1',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		...extra,
	})}`
}

const tokenRequest = (body: Record<string, string>) =>
	exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ client_id: NATIVE_CLIENT.clientId, ...body }),
	})

/** The native app's sign-in, run against the Worker: authorize (signed in) → code → tokens. */
async function nativeSignIn(headers: Headers) {
	const { verifier, challenge } = await pkce()
	const res = await exports.default.fetch(authorizeURL(challenge), { headers, redirect: 'manual' })
	const location = new URL(res.headers.get('location') ?? '')
	expect(`${location.protocol}//${location.host}${location.pathname}`).toBe(
		NATIVE_CLIENT.redirectUri,
	)
	expect(location.searchParams.get('state')).toBe('state-1')
	const code = location.searchParams.get('code') ?? ''
	const tokens = await tokenRequest({
		grant_type: 'authorization_code',
		code,
		redirect_uri: NATIVE_CLIENT.redirectUri,
		code_verifier: verifier,
		resource: `${BASE}/api/v1`,
	})
	expect(tokens.status).toBe(200)
	return tokens.json<{ access_token: string; refresh_token: string; expires_in: number }>()
}

const api = (path: string, token?: string, init: RequestInit = {}) =>
	exports.default.fetch(`${BASE}/api/v1${path}`, {
		...init,
		headers: {
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...init.headers,
		},
	})

async function ownerWithAgent(email: string) {
	const owner = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: owner.headers })
	const agentId = `agent-${crypto.randomUUID()}`
	await db
		.insert(agents)
		.values({ id: agentId, organizationId, name: 'Helper', templateId: 'assistant' })
	await db
		.update(orgBilling)
		.set({ balanceMicroUsd: 1_000_000 })
		.where(eq(orgBilling.organizationId, organizationId))
	return { ...owner, organizationId, agentId }
}

describe('native sign-in (oauthProvider + PKCE)', () => {
	it('sends a signed-out user to /sign-in with the signed authorization query', async () => {
		const { challenge } = await pkce()
		const res = await exports.default.fetch(authorizeURL(challenge), { redirect: 'manual' })
		const location = new URL(res.headers.get('location') ?? '', BASE)
		expect(location.pathname).toBe('/sign-in')
		expect(location.searchParams.get('client_id')).toBe(NATIVE_CLIENT.clientId)
		expect(location.searchParams.get('sig')).toBeTruthy()
		// The sign-in page renders for it (it would redirect a plain signed-in visit to /).
		expect((await exports.default.fetch(location)).status).toBe(200)
	})

	it('refuses an authorization without PKCE and a foreign redirect', async () => {
		const owner = await signUp('nopkce@example.com')
		const { challenge } = await pkce()
		const noPkce = await exports.default.fetch(
			authorizeURL(challenge).replace(/&code_challenge[^&]*/g, ''),
			{ headers: owner.headers, redirect: 'manual' },
		)
		expect(new URL(noPkce.headers.get('location') ?? '').searchParams.get('error')).toBe(
			'invalid_request',
		)
		const foreign = await exports.default.fetch(
			authorizeURL(challenge, { redirect_uri: 'https://evil.example/cb' }),
			{ headers: owner.headers, redirect: 'manual' },
		)
		expect(foreign.headers.get('location') ?? '').not.toContain('evil.example')
	})

	it('refuses OAuth client management to a signed-in user', async () => {
		const owner = await signUp('clients@example.com')
		const res = await exports.default.fetch(`${BASE}/api/auth/oauth2/create-client`, {
			method: 'POST',
			headers: {
				...Object.fromEntries(owner.headers),
				'content-type': 'application/json',
				origin: BASE,
			},
			body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'], skip_consent: true }),
		})
		expect(res.ok).toBe(false)
		expect(res.status).toBe(401)
	})

	it('exchanges the code only with the right verifier', async () => {
		const owner = await signUp('verifier@example.com')
		const { challenge } = await pkce()
		const res = await exports.default.fetch(authorizeURL(challenge), {
			headers: owner.headers,
			redirect: 'manual',
		})
		const code = new URL(res.headers.get('location') ?? '').searchParams.get('code') ?? ''
		const wrong = await tokenRequest({
			grant_type: 'authorization_code',
			code,
			redirect_uri: NATIVE_CLIENT.redirectUri,
			code_verifier: (await pkce()).verifier,
			resource: `${BASE}/api/v1`,
		})
		expect(wrong.ok).toBe(false)
		expect(await wrong.json()).toMatchObject({ error_description: 'code verification failed' })
	})

	it('issues a JWT access token for /api/v1 and a refresh token that renews it', async () => {
		const owner = await signUp('tokens@example.com')
		const tokens = await nativeSignIn(owner.headers)
		const claims = decodeJwt(tokens.access_token)
		expect(claims).toMatchObject({ sub: owner.user.id, azp: NATIVE_CLIENT.clientId })
		expect(claims.aud).toContain(`${BASE}/api/v1`)
		expect(tokens.refresh_token).toBeTruthy()
		const renewed = await tokenRequest({
			grant_type: 'refresh_token',
			refresh_token: tokens.refresh_token,
			resource: `${BASE}/api/v1`,
		})
		expect(renewed.status).toBe(200)
		const { access_token } = await renewed.json<{ access_token: string }>()
		expect((await api('/me', access_token)).status).toBe(200)
	})
})

describe('/api/v1', () => {
	it('refuses a missing, malformed or foreign bearer', async () => {
		const missing = await api('/me')
		expect(missing.status).toBe(401)
		expect(apiV1Error.parse(await missing.json()).error).toBe('UNAUTHORIZED')
		expect((await api('/me', 'not-a-jwt')).status).toBe(401)
		// A connect token is signed by the same key but for hare-agents, so it is not an API bearer.
		const { headers, agentId } = await ownerWithAgent('foreign@example.com')
		const { token } = await issueConnectToken({ auth, headers, db, agentId })
		expect((await api('/me', token)).status).toBe(401)
	})

	it('refuses an expired bearer', async () => {
		const owner = await signUp('expired@example.com')
		const { token } = await auth.api.signJWT({
			body: {
				payload: {
					sub: owner.user.id,
					aud: `${BASE}/api/v1`,
					iss: `${BASE}/api/auth`,
					iat: Math.floor(Date.now() / 1000) - 7200,
					exp: Math.floor(Date.now() / 1000) - 3600,
				},
			},
		})
		expect((await api('/me', token)).status).toBe(401)
	})

	it('refuses a banned user’s bearer', async () => {
		const owner = await signUp('banned@example.com')
		const { access_token } = await nativeSignIn(owner.headers)
		await db.update(userTable).set({ banned: true }).where(eq(userTable.id, owner.user.id))
		expect((await api('/me', access_token)).status).toBe(401)
	})

	it('returns the user and their orgs, then the org’s agents', async () => {
		const { headers, user, organizationId, agentId } = await ownerWithAgent('me@example.com')
		const { access_token } = await nativeSignIn(headers)
		const me = apiV1Me.parse(await (await api('/me', access_token)).json())
		expect(me.user.id).toBe(user.id)
		expect(me.orgs).toEqual([expect.objectContaining({ id: organizationId, role: 'owner' })])
		const list = apiV1Agents.parse(
			await (await api(`/orgs/${organizationId}/agents`, access_token)).json(),
		)
		expect(list.role).toBe('owner')
		expect(list.agents.map((a) => a.id)).toEqual([agentId])
	})

	it('refuses a non-member’s bearer for another org', async () => {
		const other = await ownerWithAgent('other-org@example.com')
		const outsider = await signUp('outsider@example.com')
		const { access_token } = await nativeSignIn(outsider.headers)
		const res = await api(`/orgs/${other.organizationId}/agents`, access_token)
		expect(res.status).toBe(403)
		const token = await api(
			`/orgs/${other.organizationId}/agents/${other.agentId}/connect-token`,
			access_token,
			{ method: 'POST' },
		)
		expect(token.status).toBe(403)
	})

	it('issues the same connect token as the connectToken server function', async () => {
		const { headers, organizationId, agentId } = await ownerWithAgent('same@example.com')
		const { access_token } = await nativeSignIn(headers)
		const res = await api(`/orgs/${organizationId}/agents/${agentId}/connect-token`, access_token, {
			method: 'POST',
		})
		expect(res.status).toBe(200)
		const viaApi = apiV1ConnectToken.parse(await res.json())
		const viaSession = await issueConnectToken({ auth, headers, db, agentId })
		expect(viaApi.name).toBe(viaSession.name)
		expect(viaApi.agent).toBe(viaSession.agent)
		const strip = ({ iat: _i, exp: _e, ...claims }: Record<string, unknown>) => claims
		expect(strip(decodeJwt(viaApi.token))).toEqual(strip(decodeJwt(viaSession.token)))
	})

	it('serves the published schemas without a bearer', async () => {
		const res = await api('/schemas/api-v1.schema.json')
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ properties: { me: { type: 'object' } } })
		expect((await api('/schemas/nope.json')).status).toBe(404)
		expect((await api('/schemas/%E0')).status).toBe(400)
	})

	it('keeps member roles in the agents response', async () => {
		const { organizationId } = await ownerWithAgent('roles-owner@example.com')
		const guest = await signUp('roles-member@example.com')
		await db.insert(member).values({
			id: crypto.randomUUID(),
			organizationId,
			userId: guest.user.id,
			role: 'member',
			createdAt: new Date(),
		})
		const { access_token } = await nativeSignIn(guest.headers)
		const list = apiV1Agents.parse(
			await (await api(`/orgs/${organizationId}/agents`, access_token)).json(),
		)
		expect(list.role).toBe('member')
	})

	it('requires a bearer for catalog, definition and version routes', async () => {
		expect((await api('/catalog/chat')).status).toBe(401)
		expect((await api('/orgs/o/agents/a/definition')).status).toBe(401)
		expect(
			(
				await api('/orgs/o/agents/a/versions', undefined, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ definition: {} }),
				})
			).status,
		).toBe(401)
	})

	it('rejects session-cookie-only requests to bearer-only routes', async () => {
		const { headers, organizationId, agentId } = await ownerWithAgent('cookie-only@example.com')
		const cookieHeaders = Object.fromEntries(headers)
		const catalogRes = await exports.default.fetch(`${BASE}/api/v1/catalog/chat`, {
			headers: cookieHeaders,
		})
		expect(catalogRes.status).toBe(401)
		const connectRes = await exports.default.fetch(
			`${BASE}/api/v1/orgs/${organizationId}/agents/${agentId}/connect-token`,
			{
				method: 'POST',
				headers: { ...cookieHeaders, origin: BASE },
			},
		)
		expect(connectRes.status).toBe(401)
	})

	it('decodes route params once and returns 405 for wrong method', async () => {
		const { headers, organizationId } = await ownerWithAgent('single-decode@example.com')
		const encodedId = 'agent%20encoded'
		await db
			.insert(agents)
			.values({ id: encodedId, organizationId, name: 'Encoded', templateId: 'assistant' })
		const { access_token } = await nativeSignIn(headers)
		const tokenRes = await api(
			`/orgs/${organizationId}/agents/agent%2520encoded/connect-token`,
			access_token,
			{ method: 'POST' },
		)
		expect(tokenRes.status).toBe(200)
		const viaApi = apiV1ConnectToken.parse(await tokenRes.json())
		expect(decodeJwt(viaApi.token).aid).toBe(encodedId)

		expect((await api('/catalog/a%25', access_token)).status).toBe(404)
		expect((await api('/schemas/a%25')).status).toBe(404)
		expect((await api('/catalog/chat', access_token, { method: 'POST' })).status).toBe(405)
	})

	it('returns offered catalog models with integer prices, efforts and voices', async () => {
		const owner = await signUp('catalog-api@example.com')
		const { access_token } = await nativeSignIn(owner.headers)

		const chat = apiV1Catalog.parse(await (await api('/catalog/chat', access_token)).json())
		expect(chat.kind).toBe('chat')
		expect(chat.models.map((m) => m.id)).toEqual([CHAT_MODEL, EFFORT_MODEL])
		expect(chat.models[0]).toMatchObject({
			id: CHAT_MODEL,
			price: { input: 100_000, cachedInput: 10_000, output: 300_000 },
			contextWindow: 128_000,
			efforts: [],
			voices: [],
		})
		expect(chat.models[1]?.efforts).toEqual(['none', 'low', 'high'])

		const tts = apiV1Catalog.parse(await (await api('/catalog/tts', access_token)).json())
		expect(tts.models).toEqual([
			expect.objectContaining({
				id: TTS_MODEL,
				price: { 'per 1k characters': 15_000 },
				voices: ['asteria', 'luna'],
			}),
		])

		const stt = apiV1Catalog.parse(await (await api('/catalog/stt', access_token)).json())
		expect(stt.models).toEqual([
			expect.objectContaining({
				id: STT_MODEL,
				price: { 'per audio minute': 7_700 },
				voices: [],
			}),
		])

		expect((await api('/catalog/unknown', access_token)).status).toBe(404)
	})

	it('reads the active definition and saves validated versions', async () => {
		const owner = await signUp('def-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const { id: agentId } = await invoke(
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
			{ templateId: 'assistant', name: 'Helper', modelId: CHAT_MODEL },
			organizationId,
		)
		const { access_token } = await nativeSignIn(owner.headers)

		const readRes = await api(`/orgs/${organizationId}/agents/${agentId}/definition`, access_token)
		expect(readRes.status).toBe(200)
		const current = apiV1AgentDefinition.parse(await readRes.json())
		expect(current.agent).toEqual({ id: agentId, name: 'Helper', versionNumber: 1 })
		expect(current.canEdit).toBe(true)
		expect(current.sent).toEqual({ model: 'provider-default', fallback: 'provider-default' })

		const nextDef = {
			...current.definition,
			name: 'Renamed',
			model: { ...current.definition.model, id: EFFORT_MODEL, fallbackId: CHAT_MODEL },
			voice: {
				...current.definition.voice,
				stt: { model: STT_MODEL },
				tts: { model: TTS_MODEL, speaker: 'luna' },
			},
		}
		const postVersion = (definition: unknown, token = access_token) =>
			api(`/orgs/${organizationId}/agents/${agentId}/versions`, token, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ definition }),
			})

		const saveRes = await postVersion(nextDef)
		expect(saveRes.status).toBe(200)
		const saved = apiV1SaveVersion.parse(await saveRes.json())
		expect(saved.versionNumber).toBe(2)

		const versions = await db.select().from(agentVersions).where(eq(agentVersions.agentId, agentId))
		expect(versions.map((v) => v.number).sort()).toEqual([1, 2])

		const after = apiV1AgentDefinition.parse(
			await (
				await api(`/orgs/${organizationId}/agents/${agentId}/definition`, access_token)
			).json(),
		)
		expect(after.agent).toEqual({ id: agentId, name: 'Renamed', versionNumber: 2 })
		expect(after.sent).toEqual({ model: 'low', fallback: 'provider-default' })

		// Invalid model rejected by the same server-side validation as web settings save.
		const badModel = await postVersion({
			...nextDef,
			model: { ...nextDef.model, id: '@cf/test/unpriced' },
		})
		expect(badModel.status).toBe(400)
		expect(apiV1Error.parse(await badModel.json()).message).toMatch('chat model is not offered')

		// Member can read definition (canEdit: false) but cannot save.
		const guest = await signUp('def-member@example.com')
		await db.insert(member).values({
			id: crypto.randomUUID(),
			organizationId,
			userId: guest.user.id,
			role: 'member',
			createdAt: new Date(),
		})
		const guestToken = (await nativeSignIn(guest.headers)).access_token
		const guestRead = apiV1AgentDefinition.parse(
			await (await api(`/orgs/${organizationId}/agents/${agentId}/definition`, guestToken)).json(),
		)
		expect(guestRead.canEdit).toBe(false)
		expect((await postVersion(nextDef, guestToken)).status).toBe(403)

		// Wrong org returns 404 when the caller owns another org and requests this agent under it.
		const otherOwner = await signUp('def-other-org@example.com')
		const { organizationId: otherOrgId } = await requireMember({
			auth,
			headers: otherOwner.headers,
		})
		const otherToken = (await nativeSignIn(otherOwner.headers)).access_token
		expect((await api(`/orgs/${otherOrgId}/agents/${agentId}/definition`, otherToken)).status).toBe(
			404,
		)
		expect(
			(
				await api(`/orgs/${otherOrgId}/agents/${agentId}/versions`, otherToken, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ definition: nextDef }),
				})
			).status,
		).toBe(404)
	})

	it('serves OpenAPI JSON with the core operationIds', async () => {
		const res = await api('/openapi/json')
		expect(res.status).toBe(200)
		const doc = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()
		const operationIds = Object.values(doc.paths).flatMap((methods) =>
			Object.values(methods)
				.map((op) => op.operationId)
				.filter((id): id is string => Boolean(id)),
		)
		expect(operationIds).toEqual(
			expect.arrayContaining([
				'listAgents',
				'newAgentOptions',
				'createAgent',
				'getAgentSettings',
				'getAgentDefinition',
				'getAgentSettingsSpec',
				'saveAgentVersion',
				'listMembersAndInvites',
				'createInviteLink',
				'revokeInvite',
				'acceptInvite',
				'getInviteInfo',
				'setInviteCookie',
				'clearInviteCookie',
				'getUsageSummary',
				'setOrgTimezone',
				'getDailySpend',
				'listLedgerEntries',
				'isPlatformAdmin',
				'listAdminOrgs',
				'listAdminReconcileRuns',
				'grantCredits',
				'setOrgCaps',
				'setOrgSuspended',
				'setOrgVoice',
			]),
		)
	})

	it('refuses cookie POST without a matching Origin (CSRF) and allows matching Origin', async () => {
		const owner = await signUp('csrf-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const body = JSON.stringify({
			templateId: 'assistant',
			name: 'Cookie Agent',
			modelId: CHAT_MODEL,
		})
		const missingOrigin = await exports.default.fetch(
			`${BASE}/api/v1/orgs/${organizationId}/agents`,
			{
				method: 'POST',
				headers: {
					...Object.fromEntries(owner.headers),
					'content-type': 'application/json',
				},
				body,
			},
		)
		expect(missingOrigin.status).toBe(403)

		const wrongOrigin = await exports.default.fetch(
			`${BASE}/api/v1/orgs/${organizationId}/agents`,
			{
				method: 'POST',
				headers: {
					...Object.fromEntries(owner.headers),
					'content-type': 'application/json',
					origin: 'https://evil.example',
				},
				body,
			},
		)
		expect(wrongOrigin.status).toBe(403)

		const ok = await exports.default.fetch(`${BASE}/api/v1/orgs/${organizationId}/agents`, {
			method: 'POST',
			headers: {
				...Object.fromEntries(owner.headers),
				'content-type': 'application/json',
				origin: BASE,
			},
			body,
		})
		expect(ok.status).toBe(200)
		expect(await ok.json<{ id: string }>()).toEqual({ id: expect.stringMatching(/^agent_/) })
	})
})

describe('DELETE /api/v1/me', () => {
	it('requires authentication', async () => {
		const missing = await api('/me', undefined, { method: 'DELETE' })
		expect(missing.status).toBe(401)
		expect(apiV1Error.parse(await missing.json())).toMatchObject({
			error: 'UNAUTHORIZED',
		})

		const invalid = await api('/me', 'not-a-jwt', { method: 'DELETE' })
		expect(invalid.status).toBe(401)
		expect(apiV1Error.parse(await invalid.json())).toMatchObject({
			error: 'UNAUTHORIZED',
		})
	})

	it('deletes personal/shared/ledger orgs cleanly and revokes sessions and OAuth tokens', async () => {
		const owner = await ownerWithAgent('delete-account@example.com')
		const tokens = await nativeSignIn(owner.headers)

		const colleague = await signUp('delete-account-colleague@example.com')
		const sharedOrgId = `org-${crypto.randomUUID()}`
		const ledgerOrgId = `org-${crypto.randomUUID()}`
		const sharedMemberId = crypto.randomUUID()
		const sharedAgentId = `agent-${crypto.randomUUID()}`
		const ledgerReconcileId = crypto.randomUUID()
		await db.insert(organization).values([
			{
				id: sharedOrgId,
				name: 'Shared Org',
				slug: sharedOrgId,
				createdAt: new Date(),
			},
			{
				id: ledgerOrgId,
				name: 'Ledger Org',
				slug: ledgerOrgId,
				createdAt: new Date(),
			},
		])
		await db
			.insert(orgBilling)
			.values([{ organizationId: sharedOrgId }, { organizationId: ledgerOrgId }])
		await db.insert(member).values([
			{
				id: crypto.randomUUID(),
				organizationId: sharedOrgId,
				userId: owner.user.id,
				role: 'owner',
				createdAt: new Date(),
			},
			{
				id: sharedMemberId,
				organizationId: sharedOrgId,
				userId: colleague.user.id,
				role: 'admin',
				createdAt: new Date(Date.now() + 1000),
			},
			{
				id: crypto.randomUUID(),
				organizationId: ledgerOrgId,
				userId: owner.user.id,
				role: 'owner',
				createdAt: new Date(),
			},
		])
		await db.insert(agents).values({
			id: sharedAgentId,
			organizationId: sharedOrgId,
			name: 'Shared Helper',
			templateId: 'assistant',
			createdBy: owner.user.id,
		})
		await db.insert(ledgerEntries).values({
			id: `ledger-${crypto.randomUUID()}`,
			organizationId: ledgerOrgId,
			kind: 'grant',
			microUsd: 1_000_000,
			baseMicroUsd: 1_000_000,
			ref: `${ledgerOrgId}:grant`,
			createdBy: owner.user.id,
		})
		await db.insert(reconcileRuns).values({
			id: ledgerReconcileId,
			windowStart: new Date(Date.now() - 60_000),
			windowEnd: new Date(),
			organizationId: ledgerOrgId,
			ledgerBaseMicroUsd: 1_000_000,
			gatewayMicroUsd: 0,
			balanceDriftMicroUsd: 0,
			status: 'ok',
		})

		expect(await db.$count(session, eq(session.userId, owner.user.id))).toBeGreaterThan(0)
		expect(
			await db.$count(oauthRefreshToken, eq(oauthRefreshToken.userId, owner.user.id)),
		).toBeGreaterThan(0)

		const res = await api('/me', tokens.access_token, { method: 'DELETE' })
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toBe('no-store')
		const deleted = await res.json<{
			ok: boolean
			deletedOrganizations: string[]
			retainedOrganizations: string[]
		}>()
		expect(deleted.ok).toBe(true)
		expect(deleted.deletedOrganizations).toEqual([owner.organizationId])
		expect([...deleted.retainedOrganizations].sort()).toEqual([sharedOrgId, ledgerOrgId].sort())

		// Personal org and its data are gone; the user and credentials are gone.
		expect(await db.$count(userTable, eq(userTable.id, owner.user.id))).toBe(0)
		expect(await db.$count(organization, eq(organization.id, owner.organizationId))).toBe(0)
		expect(await db.$count(orgBilling, eq(orgBilling.organizationId, owner.organizationId))).toBe(0)
		expect(await db.$count(agents, eq(agents.id, owner.agentId))).toBe(0)
		expect(await db.$count(member, eq(member.userId, owner.user.id))).toBe(0)
		expect(await db.$count(session, eq(session.userId, owner.user.id))).toBe(0)
		expect(await db.$count(account, eq(account.userId, owner.user.id))).toBe(0)
		expect(await db.$count(oauthAccessToken, eq(oauthAccessToken.userId, owner.user.id))).toBe(0)
		expect(await db.$count(oauthRefreshToken, eq(oauthRefreshToken.userId, owner.user.id))).toBe(0)
		expect(await db.$count(oauthConsent, eq(oauthConsent.userId, owner.user.id))).toBe(0)

		// Shared org stays with its other member, who inherits ownership; its agent stays.
		expect(await db.$count(organization, eq(organization.id, sharedOrgId))).toBe(1)
		expect(await db.$count(agents, eq(agents.id, sharedAgentId))).toBe(1)
		const [sharedAgent] = await db.select().from(agents).where(eq(agents.id, sharedAgentId))
		expect(sharedAgent?.createdBy).toBeNull()
		const [sharedMember] = await db.select().from(member).where(eq(member.id, sharedMemberId))
		expect(sharedMember?.role).toBe('owner')
		expect(await db.$count(userTable, eq(userTable.id, colleague.user.id))).toBe(1)

		// Ledger org keeps its append-only history and is suspended; reconcile runs stay too.
		expect(await db.$count(organization, eq(organization.id, ledgerOrgId))).toBe(1)
		expect(await db.$count(ledgerEntries, eq(ledgerEntries.organizationId, ledgerOrgId))).toBe(1)
		expect(await db.$count(reconcileRuns, eq(reconcileRuns.id, ledgerReconcileId))).toBe(1)
		const [ledgerBilling] = await db
			.select()
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, ledgerOrgId))
		expect(ledgerBilling?.status).toBe('suspended')

		// Old bearer, cookie session, and refresh token no longer work.
		expect((await api('/me', tokens.access_token)).status).toBe(401)
		expect(
			(
				await exports.default.fetch(`${BASE}/api/v1/me`, {
					headers: Object.fromEntries(owner.headers),
				})
			).status,
		).toBe(401)
		const refreshed = await tokenRequest({
			grant_type: 'refresh_token',
			refresh_token: tokens.refresh_token,
			resource: `${BASE}/api/v1`,
		})
		expect(refreshed.ok).toBe(false)
	})

	it('requires a matching Origin for a cookie-session delete, then deletes the account', async () => {
		const owner = await signUp('cookie-delete@example.com')
		const cookieHeaders = Object.fromEntries(owner.headers)

		const noOrigin = await exports.default.fetch(`${BASE}/api/v1/me`, {
			method: 'DELETE',
			headers: cookieHeaders,
		})
		expect(noOrigin.status).toBe(403)
		expect(await db.$count(userTable, eq(userTable.id, owner.user.id))).toBe(1)

		const wrongOrigin = await exports.default.fetch(`${BASE}/api/v1/me`, {
			method: 'DELETE',
			headers: { ...cookieHeaders, origin: 'https://evil.example' },
		})
		expect(wrongOrigin.status).toBe(403)
		expect(await db.$count(userTable, eq(userTable.id, owner.user.id))).toBe(1)

		const ok = await exports.default.fetch(`${BASE}/api/v1/me`, {
			method: 'DELETE',
			headers: { ...cookieHeaders, origin: BASE },
		})
		expect(ok.status).toBe(200)
		expect(await db.$count(userTable, eq(userTable.id, owner.user.id))).toBe(0)
	})
})
