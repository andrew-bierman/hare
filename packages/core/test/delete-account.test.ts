// Account deletion against real D1 (miniflare): org cleanup, FK ordering, and credential revocation.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import {
	account,
	member,
	oauthAccessToken,
	oauthClient,
	oauthConsent,
	oauthRefreshToken,
	organization,
	session,
	user,
} from '@hare/data/auth-schema'
import { agents, ledgerEntries, orgBilling, reconcileRuns } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	createApi,
	DeleteAccountOutput,
	deleteAccountOp,
	invoke,
	isMcpExcludedOperation,
	MCP_EXCLUDED_OPERATIONS,
	operations,
	type Principal,
} from '../src'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const TOKEN_CLIENT = 'delete-account-test-client'
const FUTURE = () => new Date(Date.now() + 60 * 60 * 1000)
const NOW = () => new Date()

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	await db
		.insert(oauthClient)
		.values({
			id: TOKEN_CLIENT,
			clientId: TOKEN_CLIENT,
			name: 'Delete account test client',
			redirectUris: ['https://app.example/cb'],
			createdAt: NOW(),
			updatedAt: NOW(),
		})
		.onConflictDoNothing()
})

const tag = () => crypto.randomUUID().slice(0, 8)

async function seedUser(name: string) {
	const id = `user-${tag()}`
	const email = `${id}@example.com`
	await db.insert(user).values({ id, name, email, emailVerified: true })
	return { id, name, email }
}

const principalOf = (u: { id: string; name: string; email: string }): Principal => ({
	user: { id: u.id, name: u.name, email: u.email, image: null },
	isPlatformAdmin: () => Promise.resolve(false),
})

async function seedOrg(
	name: string,
	ownerId: string,
	opts: { ledger?: boolean; role?: 'owner' | 'admin' | 'member' } = {},
) {
	const id = `org-${tag()}`
	await db.insert(organization).values({
		id,
		name,
		slug: id,
		createdAt: NOW(),
		metadata: JSON.stringify({ personal: name === 'Personal' }),
	})
	await db.insert(orgBilling).values({ organizationId: id })
	await db.insert(member).values({
		id: `member-${tag()}`,
		organizationId: id,
		userId: ownerId,
		role: opts.role ?? 'owner',
		createdAt: NOW(),
	})
	if (opts.ledger) {
		await db.insert(ledgerEntries).values({
			id: `ledger-${tag()}`,
			organizationId: id,
			kind: 'grant',
			microUsd: 1_000_000,
			baseMicroUsd: 1_000_000,
			ref: `${id}:grant`,
		})
	}
	return id
}

async function seedCredentials(userId: string, sessionId = `session-${tag()}`) {
	const tokenSuffix = tag()
	await db.insert(session).values({
		id: sessionId,
		token: `session-token-${tokenSuffix}`,
		userId,
		expiresAt: FUTURE(),
		updatedAt: NOW(),
	})
	await db.insert(account).values({
		id: `account-${tokenSuffix}`,
		accountId: `provider-account-${tokenSuffix}`,
		providerId: 'github',
		userId,
		updatedAt: NOW(),
	})
	const refreshId = `refresh-${tokenSuffix}`
	await db.insert(oauthRefreshToken).values({
		id: refreshId,
		token: `refresh-token-${tokenSuffix}`,
		clientId: TOKEN_CLIENT,
		sessionId,
		userId,
		expiresAt: FUTURE(),
		createdAt: NOW(),
		scopes: ['openid', 'offline_access'],
	})
	await db.insert(oauthAccessToken).values({
		id: `access-${tokenSuffix}`,
		token: `access-token-${tokenSuffix}`,
		clientId: TOKEN_CLIENT,
		sessionId,
		userId,
		refreshId,
		expiresAt: FUTURE(),
		createdAt: NOW(),
		scopes: ['openid'],
	})
	await db.insert(oauthConsent).values({
		id: `consent-${tokenSuffix}`,
		clientId: TOKEN_CLIENT,
		userId,
		scopes: ['openid'],
		createdAt: NOW(),
		updatedAt: NOW(),
	})
	return sessionId
}

describe('deleteAccount operation', () => {
	it('is registered as DELETE /api/v1/me and excluded from MCP', () => {
		expect(operations).toContain(deleteAccountOp)
		expect(deleteAccountOp.http).toEqual({ method: 'DELETE', path: '/me' })
		expect(MCP_EXCLUDED_OPERATIONS.has('deleteAccount')).toBe(true)
		expect(isMcpExcludedOperation(deleteAccountOp)).toBe(true)
	})

	it('rejects an unauthenticated call', async () => {
		await expect(invoke(deleteAccountOp, { db }, null, undefined)).rejects.toMatchObject({
			httpStatus: 401,
		})
	})

	it('deletes a personal user, personal org, agent, session, and OAuth credentials', async () => {
		const u = await seedUser('Personal User')
		const orgId = await seedOrg('Personal', u.id)
		const agentId = `agent-${tag()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name: 'Helper',
			templateId: 'assistant',
			createdBy: u.id,
		})
		// reconcile_runs also references the org without ON DELETE cascade.
		await db.insert(reconcileRuns).values({
			id: `reconcile-${tag()}`,
			windowStart: new Date(Date.now() - 60_000),
			windowEnd: new Date(),
			organizationId: orgId,
			ledgerBaseMicroUsd: 0,
			gatewayMicroUsd: 0,
			balanceDriftMicroUsd: 0,
			status: 'ok',
		})
		await seedCredentials(u.id)

		const result = await invoke(deleteAccountOp, { db }, principalOf(u), undefined)
		expect(DeleteAccountOutput.parse(result)).toEqual({
			ok: true,
			deletedOrganizations: [orgId],
			retainedOrganizations: [],
		})

		expect(await db.$count(user, eq(user.id, u.id))).toBe(0)
		expect(await db.$count(organization, eq(organization.id, orgId))).toBe(0)
		expect(await db.$count(orgBilling, eq(orgBilling.organizationId, orgId))).toBe(0)
		expect(await db.$count(agents, eq(agents.id, agentId))).toBe(0)
		expect(await db.$count(member, eq(member.userId, u.id))).toBe(0)
		expect(await db.$count(reconcileRuns, eq(reconcileRuns.organizationId, orgId))).toBe(0)
		expect(await db.$count(session, eq(session.userId, u.id))).toBe(0)
		expect(await db.$count(account, eq(account.userId, u.id))).toBe(0)
		expect(await db.$count(oauthAccessToken, eq(oauthAccessToken.userId, u.id))).toBe(0)
		expect(await db.$count(oauthRefreshToken, eq(oauthRefreshToken.userId, u.id))).toBe(0)
		expect(await db.$count(oauthConsent, eq(oauthConsent.userId, u.id))).toBe(0)
	})

	it('deletes a shared-org member and hands ownership to the oldest admin', async () => {
		const leaving = await seedUser('Leaving Owner')
		const olderMember = await seedUser('Older Member')
		const admin = await seedUser('Staying Admin')
		const orgId = await seedOrg('Shared', leaving.id)
		const olderMemberId = `member-${tag()}`
		const adminMemberId = `member-${tag()}`
		await db.insert(member).values([
			{
				id: olderMemberId,
				organizationId: orgId,
				userId: olderMember.id,
				role: 'member',
				createdAt: new Date(Date.now() + 1000),
			},
			{
				id: adminMemberId,
				organizationId: orgId,
				userId: admin.id,
				role: 'admin',
				createdAt: new Date(Date.now() + 2000),
			},
		])
		const agentId = `agent-${tag()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name: 'Team Helper',
			templateId: 'assistant',
			createdBy: leaving.id,
		})
		await seedCredentials(leaving.id)
		const stayingSessionId = await seedCredentials(admin.id)

		const result = await invoke(deleteAccountOp, { db }, principalOf(leaving), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
		})

		// User and credentials are gone; the shared org, its agent, and the other members remain.
		expect(await db.$count(user, eq(user.id, leaving.id))).toBe(0)
		expect(await db.$count(organization, eq(organization.id, orgId))).toBe(1)
		expect(await db.$count(agents, eq(agents.id, agentId))).toBe(1)
		const [agentRow] = await db.select().from(agents).where(eq(agents.id, agentId))
		expect(agentRow?.createdBy).toBeNull()
		expect(await db.$count(member, eq(member.userId, leaving.id))).toBe(0)
		const [promoted] = await db.select().from(member).where(eq(member.id, adminMemberId))
		expect(promoted?.role).toBe('owner')
		const [stillMember] = await db.select().from(member).where(eq(member.id, olderMemberId))
		expect(stillMember?.role).toBe('member')
		expect(await db.$count(user, eq(user.id, olderMember.id))).toBe(1)
		expect(await db.$count(user, eq(user.id, admin.id))).toBe(1)
		expect(await db.$count(session, eq(session.id, stayingSessionId))).toBe(1)
		expect(await db.$count(session, eq(session.userId, leaving.id))).toBe(0)
	})

	it('leaves an existing owner in place when a shared org has another owner', async () => {
		const leaving = await seedUser('Leaving Co-owner')
		const existingOwner = await seedUser('Existing Owner')
		const orgId = await seedOrg('Shared Owners', leaving.id)
		const ownerMemberId = `member-${tag()}`
		await db.insert(member).values({
			id: ownerMemberId,
			organizationId: orgId,
			userId: existingOwner.id,
			role: 'owner',
			createdAt: new Date(Date.now() + 1000),
		})

		const result = await invoke(deleteAccountOp, { db }, principalOf(leaving), undefined)
		expect(result.retainedOrganizations).toEqual([orgId])
		expect(await db.$count(organization, eq(organization.id, orgId))).toBe(1)
		const [remainingOwner] = await db.select().from(member).where(eq(member.id, ownerMemberId))
		expect(remainingOwner?.role).toBe('owner')
	})

	it('retains and suspends a personal org with ledger_entries history without FK failures', async () => {
		const u = await seedUser('Payer')
		const orgId = await seedOrg('Personal', u.id, { ledger: true })
		const reconcileId = `reconcile-${tag()}`
		await db.insert(reconcileRuns).values({
			id: reconcileId,
			windowStart: new Date(Date.now() - 60_000),
			windowEnd: new Date(),
			organizationId: orgId,
			ledgerBaseMicroUsd: 1_000_000,
			gatewayMicroUsd: 0,
			balanceDriftMicroUsd: 0,
			status: 'ok',
		})
		await seedCredentials(u.id)

		const result = await invoke(deleteAccountOp, { db }, principalOf(u), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
		})

		// The append-only ledger and its org stay (suspended); the user and all credentials are gone.
		expect(await db.$count(user, eq(user.id, u.id))).toBe(0)
		expect(await db.$count(organization, eq(organization.id, orgId))).toBe(1)
		expect(await db.$count(ledgerEntries, eq(ledgerEntries.organizationId, orgId))).toBe(1)
		expect(await db.$count(reconcileRuns, eq(reconcileRuns.id, reconcileId))).toBe(1)
		expect(await db.$count(member, eq(member.userId, u.id))).toBe(0)
		const [billing] = await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId))
		expect(billing?.status).toBe('suspended')
		expect(await db.$count(session, eq(session.userId, u.id))).toBe(0)
		expect(await db.$count(oauthAccessToken, eq(oauthAccessToken.userId, u.id))).toBe(0)
		expect(await db.$count(oauthRefreshToken, eq(oauthRefreshToken.userId, u.id))).toBe(0)
		expect(await db.$count(oauthConsent, eq(oauthConsent.userId, u.id))).toBe(0)
	})

	it('leaves a shared org with ledger history active for its remaining members', async () => {
		const leaving = await seedUser('Leaving Payer')
		const staying = await seedUser('Staying Payee')
		const orgId = await seedOrg('Shared Ledger', leaving.id, { ledger: true })
		const stayingMemberId = `member-${tag()}`
		await db.insert(member).values({
			id: stayingMemberId,
			organizationId: orgId,
			userId: staying.id,
			role: 'member',
			createdAt: new Date(Date.now() + 1000),
		})

		const result = await invoke(deleteAccountOp, { db }, principalOf(leaving), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
		})

		expect(await db.$count(organization, eq(organization.id, orgId))).toBe(1)
		expect(await db.$count(ledgerEntries, eq(ledgerEntries.organizationId, orgId))).toBe(1)
		const [billing] = await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId))
		expect(billing?.status).toBe('active')
		const [promoted] = await db.select().from(member).where(eq(member.id, stayingMemberId))
		expect(promoted?.role).toBe('owner')
	})

	it('handles personal, shared, and ledger orgs together without leftover credentials', async () => {
		const u = await seedUser('Multi Org')
		const personalOrgId = await seedOrg('Personal', u.id)
		const sharedOrgId = await seedOrg('Shared', u.id)
		const ledgerOrgId = await seedOrg('Personal', u.id, { ledger: true })
		const colleague = await seedUser('Colleague')
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: sharedOrgId,
			userId: colleague.id,
			role: 'admin',
			createdAt: new Date(Date.now() + 1000),
		})
		await seedCredentials(u.id)

		const result = await invoke(deleteAccountOp, { db }, principalOf(u), undefined)
		expect(result.deletedOrganizations).toEqual([personalOrgId])
		expect(result.retainedOrganizations.sort()).toEqual([sharedOrgId, ledgerOrgId].sort())
		expect(await db.$count(organization, eq(organization.id, personalOrgId))).toBe(0)
		expect(await db.$count(organization, eq(organization.id, sharedOrgId))).toBe(1)
		expect(await db.$count(organization, eq(organization.id, ledgerOrgId))).toBe(1)
		expect(await db.$count(user, eq(user.id, u.id))).toBe(0)
		expect(await db.$count(session, eq(session.userId, u.id))).toBe(0)
		expect(await db.$count(oauthAccessToken, eq(oauthAccessToken.userId, u.id))).toBe(0)
		expect(await db.$count(oauthRefreshToken, eq(oauthRefreshToken.userId, u.id))).toBe(0)
		expect(await db.$count(oauthConsent, eq(oauthConsent.userId, u.id))).toBe(0)
	})
})

describe('DELETE /api/v1/me', () => {
	it('returns 200 with the deleteAccount result for an authenticated user', async () => {
		const u = await seedUser('Route User')
		const orgId = await seedOrg('Personal', u.id)
		await seedCredentials(u.id)
		const app = createApi({
			db,
			launched: false,
			principal: () => Promise.resolve(principalOf(u)),
		})
		const res = await app.fetch(
			new Request(`${BASE}/api/v1/me`, {
				method: 'DELETE',
				headers: { origin: BASE },
			}),
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(await res.json()).toEqual({
			ok: true,
			deletedOrganizations: [orgId],
			retainedOrganizations: [],
		})
		expect(await db.$count(user, eq(user.id, u.id))).toBe(0)
	})

	it('returns 401 without a principal', async () => {
		const app = createApi({
			db,
			launched: false,
			principal: () => Promise.resolve(null),
		})
		const res = await app.fetch(
			new Request(`${BASE}/api/v1/me`, {
				method: 'DELETE',
				headers: { origin: BASE },
			}),
		)
		expect(res.status).toBe(401)
		const body = (await res.json()) as { error: string }
		expect(body.error).toBe('UNAUTHORIZED')
	})
})
