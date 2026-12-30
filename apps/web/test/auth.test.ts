import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import {
	acceptInviteOp,
	applyMarkup,
	createInviteLinkOp,
	invoke,
	listMembersAndInvitesOp,
	loadLandingData,
	type Principal,
	revokeInviteOp,
} from '@hare/core'
import { createDb, DEFAULT_MARKUP_BPS } from '@hare/data'
import {
	account as accountTable,
	invitation as invitationTable,
	member as memberTable,
	user as userTable,
} from '@hare/data/auth-schema'
import { ledgerEntries, modelCatalog, orgBilling } from '@hare/data/schema'
import { makeSignature } from 'better-auth/crypto'
import { and, eq } from 'drizzle-orm'
import {
	SignJWT,
	decodeProtectedHeader,
	exportJWK,
	exportPKCS8,
	exportSPKI,
	generateKeyPair,
	importSPKI,
	jwtVerify,
} from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	canSignInWithApple,
	canSignInWithGithub,
	createAuth,
	isAllowedGithubId,
	withInviteContext,
} from '../src/lib/auth'
import { requireMember, requirePlatformAdmin, requireSession } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const asPrincipal = (user: {
	id: string
	name: string
	email: string
	image?: string | null
}): Principal => ({
	user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
	isPlatformAdmin: async () => false,
})

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

describe('sign-up', () => {
	it('creates a personal org with its billing row, owned by the user and active on the session', async () => {
		const { user, headers } = await signUp('ada@example.com')
		const { session, member, organizationId } = await requireMember({ auth, headers })
		expect(session.userId).toBe(user.id)
		expect(member.role).toBe('owner')
		const [billing] = await db
			.select()
			.from(orgBilling)
			.where(eq(orgBilling.organizationId, organizationId))
		expect(billing).toMatchObject({ balanceMicroUsd: 0, status: 'active' })
	})

	it('creates a missing personal org on the next sign-in', async () => {
		const ctx = await auth.$context
		// A user row written without hooks stands in for a sign-up whose org creation failed.
		const user = await ctx.adapter.create<{ id: string }>({
			model: 'user',
			data: { email: 'orphan@example.com', name: 'Orphan', emailVerified: true },
		})
		const session = await ctx.internalAdapter.createSession(user.id)
		const [member] = await db.select().from(memberTable).where(eq(memberTable.userId, user.id))
		expect(member?.role).toBe('owner')
		expect((session as { activeOrganizationId?: string }).activeOrganizationId).toBe(
			member?.organizationId,
		)
	})

	it('admits only allowlisted GitHub ids', () => {
		expect(isAllowedGithubId(env, 94939237)).toBe(true)
		expect(isAllowedGithubId(env, '1')).toBe(false)
		expect(isAllowedGithubId({ ...env, HARE_ALLOWED_GITHUB_IDS: '' }, 94939237)).toBe(false)
	})
})

describe('guards', () => {
	it('refuses a request without a session', async () => {
		await expect(requireSession({ auth, headers: new Headers() })).rejects.toMatchObject({
			statusCode: 401,
		})
	})

	it('denies a non-member whose session points at another org', async () => {
		const owner = await signUp('owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const outsider = await signUp('outsider@example.com')
		const ctx = await auth.$context
		await ctx.internalAdapter.updateSession(outsider.session.token, {
			activeOrganizationId: organizationId,
		})
		await expect(requireMember({ auth, headers: outsider.headers })).rejects.toMatchObject({
			statusCode: 403,
		})
	})

	it('limits org-admin actions to owners and admins', async () => {
		const owner = await signUp('boss@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const joiner = await signUp('member@example.com')
		await auth.api.addMember({ body: { organizationId, userId: joiner.user.id, role: 'member' } })
		await auth.api.setActiveOrganization({ headers: joiner.headers, body: { organizationId } })
		await expect(requireMember({ auth, headers: joiner.headers })).resolves.toBeTruthy()
		await expect(
			requireMember({ auth, headers: joiner.headers, roles: ['owner', 'admin'] }),
		).rejects.toMatchObject({ statusCode: 403 })
		await expect(
			requireMember({ auth, headers: owner.headers, roles: ['owner', 'admin'] }),
		).resolves.toBeTruthy()
	})

	it('admits only platform admins to admin-only actions', async () => {
		const plain = await signUp('plain@example.com')
		await expect(requirePlatformAdmin({ auth, headers: plain.headers })).rejects.toMatchObject({
			statusCode: 403,
		})
		const platformAdmin = await signUp('root@example.com', { role: 'admin' })
		await expect(
			requirePlatformAdmin({ auth, headers: platformAdmin.headers }),
		).resolves.toBeTruthy()
	})
})

describe('organizations', () => {
	it('gives every new org a billing row and deletes an org without billing history', async () => {
		const { headers } = await signUp('maker@example.com')
		const org = await auth.api.createOrganization({ headers, body: { name: 'Side', slug: 'side' } })
		const id = org?.id ?? ''
		expect(await db.$count(orgBilling, eq(orgBilling.organizationId, id))).toBe(1)
		await auth.api.deleteOrganization({ headers, body: { organizationId: id } })
		expect(await db.$count(orgBilling, eq(orgBilling.organizationId, id))).toBe(0)
	})

	it('refuses to delete an org with ledger entries', async () => {
		const { headers } = await signUp('payer@example.com')
		const { organizationId } = await requireMember({ auth, headers })
		await db.insert(ledgerEntries).values({
			id: 'grant_1',
			organizationId,
			kind: 'grant',
			microUsd: 1_000_000,
			baseMicroUsd: 1_000_000,
			ref: `${organizationId}:grant_1`,
		})
		await expect(
			auth.api.deleteOrganization({ headers, body: { organizationId } }),
		).rejects.toThrow(/suspend it/)
	})
})

describe('invites', () => {
	it('lets an invitee join with the member role', async () => {
		const owner = await signUp('inv-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		expect(invite.role).toBe('member')

		const invitee = await signUp('inv-joiner@example.com')
		const joined = await invoke(acceptInviteOp, { db }, asPrincipal(invitee.user), {
			invitationId: invite.id,
		})
		expect(joined).toEqual({ organizationId, role: 'member' })

		const [membership] = await db
			.select()
			.from(memberTable)
			.where(
				and(
					eq(memberTable.organizationId, organizationId),
					eq(memberTable.userId, invitee.user.id),
				),
			)
		expect(membership?.role).toBe('member')

		const [row] = await db.select().from(invitationTable).where(eq(invitationTable.id, invite.id))
		expect(row?.status).toBe('accepted')

		const listing = await invoke(
			listMembersAndInvitesOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		expect(listing.members.some((m) => m.userId === invitee.user.id && m.role === 'member')).toBe(
			true,
		)
		expect(listing.invitations.some((i) => i.id === invite.id)).toBe(false)
	})

	it('refuses an expired invite link for both acceptance and sign-in', async () => {
		const owner = await signUp('exp-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		await db
			.update(invitationTable)
			.set({ expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(invitationTable.id, invite.id))

		expect(await canSignInWithGithub({ env, githubId: '99999901', invitationId: invite.id })).toBe(
			false,
		)

		const invitee = await signUp('exp-joiner@example.com')
		await expect(
			invoke(acceptInviteOp, { db }, asPrincipal(invitee.user), { invitationId: invite.id }),
		).rejects.toThrow(/expired/i)
	})

	it('refuses a revoked invite link for both acceptance and sign-in', async () => {
		const owner = await signUp('rev-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		await invoke(
			revokeInviteOp,
			{ db },
			asPrincipal(owner.user),
			{ invitationId: invite.id },
			organizationId,
		)

		expect(await canSignInWithGithub({ env, githubId: '99999902', invitationId: invite.id })).toBe(
			false,
		)

		const invitee = await signUp('rev-joiner@example.com')
		await expect(
			invoke(acceptInviteOp, { db }, asPrincipal(invitee.user), { invitationId: invite.id }),
		).rejects.toThrow(/revoked/i)
	})

	it('refuses non-admins from creating or revoking invites', async () => {
		const owner = await signUp('na-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		const member = await signUp('na-member@example.com')
		await auth.api.addMember({ body: { organizationId, userId: member.user.id, role: 'member' } })

		await expect(
			invoke(createInviteLinkOp, { db }, asPrincipal(member.user), undefined, organizationId),
		).rejects.toMatchObject({ httpStatus: 403 })
		await expect(
			invoke(
				revokeInviteOp,
				{ db },
				asPrincipal(member.user),
				{ invitationId: invite.id },
				organizationId,
			),
		).rejects.toMatchObject({ httpStatus: 403 })
	})

	it('keeps the GitHub allowlist without an invite and admits a valid pending invite', async () => {
		expect(await canSignInWithGithub({ env, githubId: '99999903' })).toBe(false)

		const owner = await signUp('allow-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		expect(await canSignInWithGithub({ env, githubId: '99999903', invitationId: invite.id })).toBe(
			true,
		)
	})

	it('admits any GitHub user without an invite when HARE_LAUNCHED is true', async () => {
		expect(
			await canSignInWithGithub({
				env: { ...env, HARE_LAUNCHED: 'true' },
				githubId: '99999904',
			}),
		).toBe(true)
	})
})

describe('landing data', () => {
	it('hides pricing when HARE_LAUNCHED is false and marks up live catalog prices when true', async () => {
		const fetchedAt = new Date()
		await db
			.insert(modelCatalog)
			.values([
				{
					id: '@cf/test/landing-chat',
					kind: 'chat',
					source: 'workers-ai',
					label: 'Landing Chat',
					price: { input: 100_000, cachedInput: 50_000, output: 300_000 },
					functionCalling: true,
					fetchedAt,
				},
				{
					id: '@cf/test/landing-tts',
					kind: 'tts',
					source: 'workers-ai',
					label: 'Landing TTS',
					price: { 'per 1k characters': 15_000 },
					functionCalling: false,
					fetchedAt,
				},
			])
			.onConflictDoNothing()

		expect(await loadLandingData({ launched: false, db })).toEqual({
			launched: false,
		})

		const data = await loadLandingData({ launched: true, db })
		expect(data.launched).toBe(true)
		if (!data.launched) throw new Error('expected launched data')
		expect(data.markupBps).toBe(DEFAULT_MARKUP_BPS)

		const chat = data.chat.find((m) => m.id === '@cf/test/landing-chat')
		expect(chat?.price).toEqual({
			input: applyMarkup(100_000, DEFAULT_MARKUP_BPS),
			cachedInput: applyMarkup(50_000, DEFAULT_MARKUP_BPS),
			output: applyMarkup(300_000, DEFAULT_MARKUP_BPS),
		})
		const tts = data.tts.find((m) => m.id === '@cf/test/landing-tts')
		expect(tts?.price).toEqual({
			'per 1k characters': applyMarkup(15_000, DEFAULT_MARKUP_BPS),
		})
	})
})

describe('routes', () => {
	it('serves the JWKS', async () => {
		const res = await exports.default.fetch('https://hare.test/api/auth/jwks')
		expect(res.status).toBe(200)
		const { keys } = await res.json<{ keys: { kid: string }[] }>()
		expect(keys.length).toBeGreaterThan(0)
	})

	it('serves the invite-only landing page to a signed-out visitor at /', async () => {
		const res = await exports.default.fetch('https://hare.test/', { redirect: 'manual' })
		expect(res.status).toBe(200)
		const html = await res.text()
		expect(html).toContain('invite-only')
		expect(html).toContain('Built on Cloudflare Agents')
		expect(html).not.toContain('id="pricing"')
	})

	it('renders the app shell for a signed-in visitor at /', async () => {
		const { headers } = await signUp('home-user@example.com')
		const res = await exports.default.fetch('https://hare.test/', {
			headers,
			redirect: 'manual',
		})
		expect(res.status).toBe(200)
		const html = await res.text()
		expect(html).toContain('Agents')
		expect(html).not.toContain('invite-only')
	})

	it('server-renders the sign-in page', async () => {
		const res = await exports.default.fetch('https://hare.test/sign-in')
		expect(res.status).toBe(200)
		expect(await res.text()).toContain('Continue with GitHub')
	})

	it('derives auth baseURL, trustedOrigins, and GitHub callback from a portless origin', async () => {
		const origin = 'https://portless-dev.hare-web.localhost'
		const portlessAuth = createAuth({
			...env,
			BETTER_AUTH_URL: `${origin}/`,
			GITHUB_CLIENT_ID: 'local-client-id',
			GITHUB_CLIENT_SECRET: 'local-client-secret',
		})
		expect(portlessAuth.options.baseURL).toBe(origin)
		expect(portlessAuth.options.trustedOrigins).toEqual([origin])
		expect(portlessAuth.options.advanced?.defaultCookieAttributes?.secure).toBe(true)

		const res = await portlessAuth.handler(
			new Request(`${origin}/api/auth/sign-in/social`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin },
				body: JSON.stringify({ provider: 'github', callbackURL: `${origin}/` }),
			}),
		)
		expect(res.status).toBe(200)
		const data = await res.json<{ url: string }>()
		const redirect = new URL(data.url)
		expect(redirect.origin).toBe('https://github.com')
		expect(redirect.searchParams.get('redirect_uri')).toBe(`${origin}/api/auth/callback/github`)
	})
})

type TestAuthEnv = Parameters<typeof createAuth>[0]
type AppleProviderLike = {
	id: string
	options: {
		clientId?: string
		clientSecret?: string
		appBundleIdentifier?: string
		audience?: string | string[]
	}
}

const appleEnvBase = {
	...env,
	APPLE_CLIENT_ID: undefined,
	APPLE_CLIENT_SECRET: undefined,
	APPLE_TEAM_ID: undefined,
	APPLE_KEY_ID: undefined,
	APPLE_PRIVATE_KEY: undefined,
	APPLE_APP_BUNDLE_IDENTIFIER: undefined,
} as unknown as TestAuthEnv

const appleEnv = (overrides: Record<string, string | undefined>): TestAuthEnv => ({
	...appleEnvBase,
	...overrides,
})

let clientSecretKeys:
	| {
			privateKeyPem: string
			publicKeyPem: string
	  }
	| undefined

async function appleClientSecretKeyPair() {
	if (!clientSecretKeys) {
		const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
		clientSecretKeys = {
			privateKeyPem: await exportPKCS8(privateKey),
			publicKeyPem: await exportSPKI(publicKey),
		}
	}
	return clientSecretKeys
}

async function makeAppleIdToken(options: { sub: string; email: string; auditor: string }) {
	const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
	const kid = `test-apple-${options.sub}`
	const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }
	const token = await new SignJWT({
		email: options.email,
		email_verified: 'true',
		is_private_email: 'true',
		name: 'Apple Relay User',
	})
		.setProtectedHeader({ alg: 'RS256', kid })
		.setIssuer('https://appleid.apple.com')
		.setAudience(options.auditor)
		.setSubject(options.sub)
		.setIssuedAt()
		.setExpirationTime('5m')
		.sign(privateKey)
	return { token, jwk }
}

async function withAppleJwks<T>(jwk: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
	const originalFetch = globalThis.fetch
	globalThis.fetch = (async (
		input: Parameters<typeof fetch>[0],
		init?: Parameters<typeof fetch>[1],
	) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		if (url === 'https://appleid.apple.com/auth/keys') return Response.json({ keys: [jwk] })
		return originalFetch(input, init)
	}) as typeof fetch
	try {
		return await fn()
	} finally {
		globalThis.fetch = originalFetch
	}
}

async function authProviders(overrides: Record<string, string | undefined>) {
	const testAuth = createAuth(appleEnv(overrides))
	const ctx = await testAuth.$context
	return {
		testAuth,
		ctx,
		ids: ctx.socialProviders.map((provider) => provider.id),
		apple: ctx.socialProviders.find((provider) => provider.id === 'apple') as
			AppleProviderLike | undefined,
		optionKeys: Object.keys(testAuth.options.socialProviders ?? {}),
	}
}

async function signedInTestUser(testAuth: ReturnType<typeof createAuth>, email: string) {
	const ctx = await testAuth.$context
	const user = await ctx.internalAdapter.createUser(
		{ email, name: 'Existing User', emailVerified: true },
		{ method: 'email-password' },
	)
	const session = await ctx.internalAdapter.createSession(user.id)
	const headers = new Headers({
		cookie: `${ctx.authCookies.sessionToken.name}=${session.token}.${await makeSignature(session.token, ctx.secret)}`,
	})
	return { ctx, user, session, headers }
}

describe('apple social provider', () => {
	it('omits apple when no Apple env is configured and sets the linking policy', async () => {
		const { ids, optionKeys, testAuth } = await authProviders({})
		expect(ids).not.toContain('apple')
		expect(optionKeys).not.toContain('apple')
		expect(testAuth.options.account?.accountLinking).toMatchObject({
			enabled: true,
			trustedProviders: ['github', 'apple'],
			disableImplicitLinking: true,
			requireLocalEmailVerified: true,
			allowDifferentEmails: true,
		})
	})

	it('adds apple from client id + client secret with the bundle identifier', async () => {
		const { ids, optionKeys, apple } = await authProviders({
			APPLE_CLIENT_ID: 'com.example.hare.web',
			APPLE_CLIENT_SECRET: 'test-apple-client-secret',
			APPLE_APP_BUNDLE_IDENTIFIER: 'com.example.hare',
		})
		expect(ids).toContain('apple')
		expect(optionKeys).toContain('apple')
		expect(apple?.options.clientId).toBe('com.example.hare.web')
		expect(apple?.options.clientSecret).toBe('test-apple-client-secret')
		expect(apple?.options.appBundleIdentifier).toBe('com.example.hare')
		expect(apple?.options.audience).toEqual(['com.example.hare.web', 'com.example.hare'])
	})

	it('generates an ES256 client secret JWT when only team id, key id, and private key are set', async () => {
		const keys = await appleClientSecretKeyPair()
		const teamId = 'TEAM123456'
		const keyId = 'KEY1234567'
		const clientId = 'com.example.hare.web'
		const { ids, optionKeys, apple } = await authProviders({
			APPLE_CLIENT_ID: clientId,
			APPLE_TEAM_ID: teamId,
			APPLE_KEY_ID: keyId,
			APPLE_PRIVATE_KEY: keys.privateKeyPem,
			APPLE_APP_BUNDLE_IDENTIFIER: 'com.example.hare',
		})
		expect(ids).toContain('apple')
		expect(optionKeys).toContain('apple')
		expect(apple?.options.clientId).toBe(clientId)
		expect(apple?.options.appBundleIdentifier).toBe('com.example.hare')
		const secretJwt = apple?.options.clientSecret
		expect(typeof secretJwt).toBe('string')
		expect(decodeProtectedHeader(secretJwt ?? '')).toMatchObject({ alg: 'ES256', kid: keyId })
		const { payload } = await jwtVerify(
			secretJwt ?? '',
			await importSPKI(keys.publicKeyPem, 'ES256'),
			{ issuer: teamId, subject: clientId, audience: 'https://appleid.apple.com' },
		)
		const now = Math.floor(Date.now() / 1000)
		expect(payload.exp ?? 0).toBeGreaterThan(now)
		expect((payload.exp ?? 0) - now).toBeLessThanOrEqual(6 * 30 * 24 * 60 * 60)
	})

	it('adds a native-only apple provider from the bundle identifier alone', async () => {
		const { ids, apple } = await authProviders({
			APPLE_APP_BUNDLE_IDENTIFIER: 'com.example.hare',
		})
		expect(ids).toContain('apple')
		expect(apple?.options.clientId).toBe('com.example.hare')
		expect(apple?.options.clientSecret).toBeUndefined()
	})

	it('omits apple when APPLE_CLIENT_ID and the bundle identifier are both missing', async () => {
		const keys = await appleClientSecretKeyPair()
		for (const overrides of [
			{ APPLE_CLIENT_SECRET: 'test-apple-client-secret' },
			{
				APPLE_TEAM_ID: 'TEAM123456',
				APPLE_KEY_ID: 'KEY1234567',
				APPLE_PRIVATE_KEY: keys.privateKeyPem,
			},
		]) {
			const { ids, optionKeys } = await authProviders(overrides)
			expect(ids).not.toContain('apple')
			expect(optionKeys).not.toContain('apple')
		}
	})

	it('omits apple when no client secret and any of team id, key id, or private key is missing', async () => {
		const keys = await appleClientSecretKeyPair()
		const complete = {
			APPLE_CLIENT_ID: 'com.example.hare.web',
			APPLE_TEAM_ID: 'TEAM123456',
			APPLE_KEY_ID: 'KEY1234567',
			APPLE_PRIVATE_KEY: keys.privateKeyPem,
		}
		for (const missingKey of ['APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'] as const) {
			const partial: Record<string, string | undefined> = { ...complete }
			partial[missingKey] = undefined
			const { ids, optionKeys } = await authProviders(partial)
			expect(ids).not.toContain('apple')
			expect(optionKeys).not.toContain('apple')
		}
		const { ids, optionKeys } = await authProviders({
			APPLE_CLIENT_ID: 'com.example.hare.web',
			APPLE_TEAM_ID: 'TEAM123456',
		})
		expect(ids).not.toContain('apple')
		expect(optionKeys).not.toContain('apple')
	})
})

describe('social account linking', () => {
	const linkingEnv = (overrides: Record<string, string | undefined> = {}) => ({
		GITHUB_CLIENT_ID: 'test-github-client-id',
		GITHUB_CLIENT_SECRET: 'test-github-client-secret',
		APPLE_CLIENT_ID: 'com.example.hare.web',
		APPLE_CLIENT_SECRET: 'test-apple-client-secret',
		APPLE_APP_BUNDLE_IDENTIFIER: 'com.example.hare',
		HARE_LAUNCHED: 'true',
		...overrides,
	})

	it('explicitly links apple to a signed-in user whose email differs (private-relay style)', async () => {
		const testAuth = createAuth(appleEnv(linkingEnv()))
		const email = 'link-owner@example.com'
		const { ctx, user, headers } = await signedInTestUser(testAuth, email)
		await ctx.internalAdapter.createAccount({
			userId: user.id,
			providerId: 'github',
			accountId: 'gh-link-owner',
		})
		const appleSub = '001234.link.owner.0001'
		const { token, jwk } = await makeAppleIdToken({
			sub: appleSub,
			email: 'relay-7f3a@privaterelay.appleid.com',
			auditor: 'com.example.hare',
		})

		const linked = await withAppleJwks(jwk, () =>
			testAuth.api.linkSocialAccount({
				headers,
				body: { provider: 'apple', idToken: { token } },
			}),
		)
		expect(linked).toMatchObject({ status: true, redirect: false })
		expect(await db.$count(userTable, eq(userTable.email, email))).toBe(1)
		const accounts = await db.select().from(accountTable).where(eq(accountTable.userId, user.id))
		expect(accounts.map((account) => account.providerId).sort()).toEqual(['apple', 'github'])
		expect(accounts.find((account) => account.providerId === 'apple')?.accountId).toBe(appleSub)
	})

	it('keeps implicit linking disabled for an unlinked provider on sign-in', async () => {
		const testAuth = createAuth(appleEnv(linkingEnv()))
		const email = 'implicit-owner@example.com'
		const { ctx, user } = await signedInTestUser(testAuth, email)
		await ctx.internalAdapter.createAccount({
			userId: user.id,
			providerId: 'github',
			accountId: 'gh-implicit-owner',
		})
		const appleSub = '001234.implicit.owner.0002'
		const { token, jwk } = await makeAppleIdToken({
			sub: appleSub,
			email,
			auditor: 'com.example.hare',
		})

		await withAppleJwks(jwk, async () => {
			await expect(
				testAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
			).rejects.toThrow(/account not linked/i)
		})
		expect(await db.$count(userTable, eq(userTable.email, email))).toBe(1)
		const accounts = await db.select().from(accountTable).where(eq(accountTable.userId, user.id))
		expect(accounts.map((account) => account.providerId)).toEqual(['github'])
		expect(
			await db.$count(
				accountTable,
				and(eq(accountTable.providerId, 'apple'), eq(accountTable.accountId, appleSub)),
			),
		).toBe(0)
	})

	it('signing in twice with apple yields one user and one account row', async () => {
		const testAuth = createAuth(appleEnv(linkingEnv()))
		const email = 'double-signin@example.com'
		const appleSub = '001234.double.signin.0003'
		const { token, jwk } = await makeAppleIdToken({
			sub: appleSub,
			email,
			auditor: 'com.example.hare',
		})

		const first = await withAppleJwks(jwk, () =>
			testAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
		)
		const second = await withAppleJwks(jwk, () =>
			testAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
		)
		expect(first).toMatchObject({ redirect: false })
		expect(second).toMatchObject({ redirect: false })
		const users = await db.select().from(userTable).where(eq(userTable.email, email))
		expect(users).toHaveLength(1)
		const accounts = await db
			.select()
			.from(accountTable)
			.where(eq(accountTable.userId, users[0]?.id ?? ''))
		expect(accounts).toHaveLength(1)
		expect(accounts[0]).toMatchObject({ providerId: 'apple', accountId: appleSub })
	})
})

describe('apple sign-in gating', () => {
	const gatingEnv = {
		APPLE_CLIENT_ID: 'com.example.hare.web',
		APPLE_CLIENT_SECRET: 'test-apple-client-secret',
		APPLE_APP_BUNDLE_IDENTIFIER: 'com.example.hare',
	}

	it('keeps invite gating for apple accounts and admits launched or self-hosted instances', async () => {
		expect(await canSignInWithApple({ env, appleId: '001234.gate.helper.0001' })).toBe(false)
		expect(
			await canSignInWithApple({
				env: { ...env, HARE_LAUNCHED: 'true' },
				appleId: '001234.gate.helper.0001',
			}),
		).toBe(true)
		expect(
			await canSignInWithApple({
				env: { ...env, HARE_MODE: 'self', HARE_LAUNCHED: 'false' },
				appleId: '001234.gate.helper.0001',
			}),
		).toBe(true)

		const owner = await signUp('apple-gate-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		expect(
			await canSignInWithApple({
				env,
				appleId: '001234.gate.helper.0001',
				invitationId: invite.id,
			}),
		).toBe(true)

		await db
			.update(invitationTable)
			.set({ expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(invitationTable.id, invite.id))
		expect(
			await canSignInWithApple({
				env,
				appleId: '001234.gate.helper.0001',
				invitationId: invite.id,
			}),
		).toBe(false)
	})

	it('refuses an uninvited new apple user before writing a user or account row', async () => {
		const testAuth = createAuth(appleEnv(gatingEnv))
		const appleSub = '001234.gate.denied.0002'
		const email = 'apple-gate-denied@privaterelay.appleid.com'
		const { token, jwk } = await makeAppleIdToken({
			sub: appleSub,
			email,
			auditor: 'com.example.hare',
		})

		await withAppleJwks(jwk, async () => {
			await expect(
				testAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
			).rejects.toThrow(/Failed to get user info/i)
		})
		expect(await db.$count(userTable, eq(userTable.email, email))).toBe(0)
		expect(
			await db.$count(
				accountTable,
				and(eq(accountTable.providerId, 'apple'), eq(accountTable.accountId, appleSub)),
			),
		).toBe(0)
	})

	it('admits an apple user holding a valid invite cookie context', async () => {
		const testAuth = createAuth(appleEnv(gatingEnv))
		const appleSub = '001234.gate.invited.0003'
		const email = 'apple-gate-invited@privaterelay.appleid.com'
		const owner = await signUp('apple-invite-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			asPrincipal(owner.user),
			undefined,
			organizationId,
		)
		const { token, jwk } = await makeAppleIdToken({
			sub: appleSub,
			email,
			auditor: 'com.example.hare',
		})

		const result = await withAppleJwks(jwk, () =>
			withInviteContext(invite.id, () =>
				testAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
			),
		)
		expect(result).toMatchObject({ redirect: false })
		expect(
			await db.$count(
				accountTable,
				and(eq(accountTable.providerId, 'apple'), eq(accountTable.accountId, appleSub)),
			),
		).toBe(1)
	})

	it('admits a returning apple account without an invite and any new apple user once launched', async () => {
		const appleSub = '001234.gate.returning.0004'
		const email = 'apple-gate-returning@privaterelay.appleid.com'
		const { token, jwk } = await makeAppleIdToken({
			sub: appleSub,
			email,
			auditor: 'com.example.hare',
		})
		const launchedAuth = createAuth(appleEnv({ ...gatingEnv, HARE_LAUNCHED: 'true' }))
		const first = await withAppleJwks(jwk, () =>
			launchedAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
		)
		expect(first).toMatchObject({ redirect: false })

		const unlaunchedAuth = createAuth(appleEnv(gatingEnv))
		const returning = await withAppleJwks(jwk, () =>
			unlaunchedAuth.api.signInSocial({ body: { provider: 'apple', idToken: { token } } }),
		)
		expect(returning).toMatchObject({ redirect: false })
		expect(await db.$count(userTable, eq(userTable.email, email))).toBe(1)
		expect(
			await db.$count(
				accountTable,
				and(eq(accountTable.providerId, 'apple'), eq(accountTable.accountId, appleSub)),
			),
		).toBe(1)
	})
})
