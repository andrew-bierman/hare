// Account deletion against real D1 (miniflare): org cleanup, FK ordering, and credential revocation.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, evaluateSpendGate } from '@hare/data'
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
import {
	agents,
	ledgerEntries,
	orgBilling,
	orgProviderKeys,
	reconcileRuns,
} from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	createApi,
	DeleteAccountOutput,
	deleteAccountOp,
	invoke,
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
	isPlatformAdmin: async () => false,
})

async function seedOrg(name: string, ownerId: string, opts: { ledger?: boolean } = {}) {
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
		role: 'owner',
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

const countFor = async <T>(table: T, where: unknown) => {
	const rows = await db
		.select()
		.from(table as never)
		.where(where as never)
	return rows.length
}

describe('deleteAccount operation', () => {
	it('is registered as DELETE /api/v1/me', () => {
		expect(operations).toContain(deleteAccountOp)
		expect(deleteAccountOp.http).toEqual({ method: 'DELETE', path: '/me' })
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

		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(await countFor(organization, eq(organization.id, orgId))).toBe(0)
		expect(await countFor(orgBilling, eq(orgBilling.organizationId, orgId))).toBe(0)
		expect(await countFor(agents, eq(agents.id, agentId))).toBe(0)
		expect(await countFor(member, eq(member.userId, u.id))).toBe(0)
		expect(await countFor(reconcileRuns, eq(reconcileRuns.organizationId, orgId))).toBe(0)
		expect(await countFor(session, eq(session.userId, u.id))).toBe(0)
		expect(await countFor(account, eq(account.userId, u.id))).toBe(0)
		expect(await countFor(oauthAccessToken, eq(oauthAccessToken.userId, u.id))).toBe(0)
		expect(await countFor(oauthRefreshToken, eq(oauthRefreshToken.userId, u.id))).toBe(0)
		expect(await countFor(oauthConsent, eq(oauthConsent.userId, u.id))).toBe(0)
	})

	it('deletes a shared-org member but leaves the org and other members intact', async () => {
		const leaving = await seedUser('Leaving Owner')
		const staying = await seedUser('Staying Member')
		const orgId = await seedOrg('Shared', leaving.id)
		const stayingMemberId = `member-${tag()}`
		await db.insert(member).values({
			id: stayingMemberId,
			organizationId: orgId,
			userId: staying.id,
			role: 'member',
			createdAt: new Date(Date.now() + 1000),
		})
		const agentId = `agent-${tag()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name: 'Team Helper',
			templateId: 'assistant',
			createdBy: leaving.id,
		})
		await seedCredentials(leaving.id)
		const stayingSessionId = await seedCredentials(staying.id)

		const result = await invoke(deleteAccountOp, { db }, principalOf(leaving), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
		})

		// User and credentials are gone; the shared org, its agent, and the other member remain.
		expect(await countFor(user, eq(user.id, leaving.id))).toBe(0)
		expect(await countFor(organization, eq(organization.id, orgId))).toBe(1)
		expect(await countFor(agents, eq(agents.id, agentId))).toBe(1)
		expect(await countFor(member, eq(member.userId, leaving.id))).toBe(0)
		const [remainingMember] = await db.select().from(member).where(eq(member.id, stayingMemberId))
		expect(remainingMember?.role).toBe('owner')
		expect(await countFor(user, eq(user.id, staying.id))).toBe(1)
		expect(await countFor(session, eq(session.id, stayingSessionId))).toBe(1)
		expect(await countFor(session, eq(session.userId, leaving.id))).toBe(0)
	})

	const addMember = async (orgId: string, role: 'owner' | 'admin' | 'member', joinedMs: number) => {
		const u = await seedUser(`Shared ${role}`)
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: orgId,
			userId: u.id,
			role,
			createdAt: new Date(Date.now() + joinedMs),
		})
		return u
	}
	const rolesIn = async (orgId: string) =>
		new Map(
			(await db.select().from(member).where(eq(member.organizationId, orgId))).map((m) => [
				m.userId,
				m.role,
			]),
		)

	it('hands ownership to an admin over an older member, and to nobody while an owner remains', async () => {
		const leaving = await seedUser('Leaving Owner')
		const orgId = await seedOrg('Shared', leaving.id)
		const older = await addMember(orgId, 'member', 1000)
		const admin = await addMember(orgId, 'admin', 2000)
		await invoke(deleteAccountOp, { db }, principalOf(leaving), undefined)
		expect(await rolesIn(orgId)).toEqual(
			new Map([
				[older.id, 'member'],
				[admin.id, 'owner'],
			]),
		)

		const second = await addMember(orgId, 'owner', 3000)
		await invoke(deleteAccountOp, { db }, principalOf(second), undefined)
		expect((await rolesIn(orgId)).get(older.id)).toBe('member')
		const [billing] = await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId))
		expect(billing?.status).toBe('active')
	})

	it('leaves an owner when both owners delete their accounts at once', async () => {
		const first = await seedUser('First Owner')
		const orgId = await seedOrg('Shared', first.id)
		const second = await addMember(orgId, 'owner', 1000)
		const staying = await addMember(orgId, 'member', 2000)
		await Promise.all(
			[first, second].map((u) => invoke(deleteAccountOp, { db }, principalOf(u), undefined)),
		)
		expect(await rolesIn(orgId)).toEqual(new Map([[staying.id, 'owner']]))
	})

	it('retains a personal org with ledger_entries history without FK failures', async () => {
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
		await db.insert(orgProviderKeys).values({
			id: `key-${tag()}`,
			organizationId: orgId,
			provider: 'anthropic',
			ciphertext: 'x',
			iv: 'x',
			last4: '1234',
		})

		const result = await invoke(deleteAccountOp, { db }, principalOf(u), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
		})

		// Nobody is left to stop its agents, so it can no longer spend credits or the stored key.
		expect(
			await evaluateSpendGate(db, {
				orgId,
				agentId: 'any',
				agentCapMicroUsd: 1_000_000,
				capMode: 'hard',
				eventCeilingMicroUsd: 1_000_000,
				origin: 'event',
			}),
		).toMatchObject({ action: 'refuse', refusal: { code: 'org_suspended' } })
		expect(await countFor(orgProviderKeys, eq(orgProviderKeys.organizationId, orgId))).toBe(0)

		// The append-only ledger and its org stay; the user and all their credentials are gone.
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(await countFor(organization, eq(organization.id, orgId))).toBe(1)
		expect(await countFor(ledgerEntries, eq(ledgerEntries.organizationId, orgId))).toBe(1)
		expect(await countFor(reconcileRuns, eq(reconcileRuns.id, reconcileId))).toBe(1)
		expect(await countFor(member, eq(member.userId, u.id))).toBe(0)
		expect(await countFor(session, eq(session.userId, u.id))).toBe(0)
		expect(await countFor(oauthAccessToken, eq(oauthAccessToken.userId, u.id))).toBe(0)
		expect(await countFor(oauthRefreshToken, eq(oauthRefreshToken.userId, u.id))).toBe(0)
		expect(await countFor(oauthConsent, eq(oauthConsent.userId, u.id))).toBe(0)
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
			principal: async () => principalOf(u),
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
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
	})

	it('returns 401 without a principal', async () => {
		const app = createApi({
			db,
			launched: false,
			principal: async () => null,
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
