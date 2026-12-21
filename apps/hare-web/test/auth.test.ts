import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import {
	acceptInviteOp,
	createInviteLinkOp,
	invoke,
	listMembersAndInvitesOp,
	type Principal,
	revokeInviteOp,
} from '@hare/core'
import { createDb, DEFAULT_MARKUP_BPS } from '@hare/data'
import { invitation as invitationTable, member as memberTable } from '@hare/data/auth-schema'
import { ledgerEntries, modelCatalog, orgBilling } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { canSignInWithGithub, createAuth, isAllowedGithubId } from '../src/lib/auth'
import { requireMember, requirePlatformAdmin, requireSession } from '../src/lib/auth-guards'
import { applyMarkup, loadLandingData } from '../src/lib/landing.server'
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

		expect(await loadLandingData({ env: { HARE_LAUNCHED: 'false' }, db })).toEqual({
			launched: false,
		})

		const data = await loadLandingData({ env: { HARE_LAUNCHED: 'true' }, db })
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
