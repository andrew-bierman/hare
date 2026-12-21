import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { member as memberTable } from '@hare/data/auth-schema'
import { ledgerEntries, orgBilling } from '@hare/data/schema'
import { makeSignature } from 'better-auth/crypto'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createAuth, isAllowedGithubId } from '../src/lib/auth'
import { requireMember, requirePlatformAdmin, requireSession } from '../src/lib/auth-guards'

const auth = createAuth(env)
const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

/** Creates a user through Better Auth (so the user hooks run), plus a signed session cookie. */
async function signUp(email: string, extra: Record<string, unknown> = {}) {
	const ctx = await auth.$context
	const user = await ctx.internalAdapter.createUser({
		email,
		name: email,
		emailVerified: true,
		...extra,
	})
	const session = await ctx.internalAdapter.createSession(user.id)
	const headers = new Headers({
		cookie: `${ctx.authCookies.sessionToken.name}=${session.token}.${await makeSignature(session.token, ctx.secret)}`,
	})
	return { user, session, headers }
}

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

describe('routes', () => {
	it('serves the JWKS', async () => {
		const res = await exports.default.fetch('https://hare.test/api/auth/jwks')
		expect(res.status).toBe(200)
		const { keys } = await res.json<{ keys: { kid: string }[] }>()
		expect(keys.length).toBeGreaterThan(0)
	})

	it('redirects a signed-out visitor from / to the sign-in page', async () => {
		const res = await exports.default.fetch('https://hare.test/', { redirect: 'manual' })
		expect(res.status).toBe(307)
		expect(res.headers.get('location')).toContain('/sign-in')
	})

	it('server-renders the sign-in page', async () => {
		const res = await exports.default.fetch('https://hare.test/sign-in')
		expect(res.status).toBe(200)
		expect(await res.text()).toContain('Continue with GitHub')
	})
})
