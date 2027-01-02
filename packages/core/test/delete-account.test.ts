// Account deletion against real D1 (miniflare): org cleanup, FK ordering, and credential revocation.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	completeAccountDeletion,
	createDb,
	evaluateSpendGate,
	isAccountClosing,
	MAX_DELETION_ATTEMPTS,
	recordAccountDeletion,
} from '@hare/data'
import {
	account,
	member,
	oauthAccessToken,
	oauthClient,
	oauthConsent,
	oauthRefreshToken,
	invitation,
	organization,
	session,
	user,
	verification,
} from '@hare/data/auth-schema'
import {
	accountDeletions,
	agentInstances,
	agentMcpServerSecrets,
	agents,
	agentSkills,
	agentVersions,
	agentWebhookEndpoints,
	appleTokens,
	contentReports,
	ledgerEntries,
	notificationPreferences,
	orgBilling,
	orgProviderKeys,
	pushDevices,
	pushSubscriptions,
	reconcileRuns,
} from '@hare/data/schema'
import { eq, inArray } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	createApi,
	DeleteAccountOutput,
	deleteAccountOp,
	finishAccountDeletions,
	invoke,
	operations,
	type Principal,
	removeMemberOp,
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

/** What hare-agents does: destroys the instances and takes them off the list. */
const destroyed: string[] = []
const destroyInstances = async ({ names }: { names: string[] }) => {
	destroyed.push(...names)
	await db.delete(agentInstances).where(inArray(agentInstances.name, names))
	return { destroyed: names.length }
}
const deps = { db, destroyInstances }
const sorted = (names: string[]) => [...names].sort()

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

	it('refuses while an administrator is signed in as the account', async () => {
		const u = await seedUser('Impersonated')
		const admin = await seedUser('Admin')
		const impersonation = `session-${tag()}`
		await db.insert(session).values({
			id: impersonation,
			token: `token-${tag()}`,
			userId: u.id,
			impersonatedBy: admin.id,
			expiresAt: FUTURE(),
			updatedAt: NOW(),
		})
		await expect(invoke(deleteAccountOp, deps, principalOf(u), undefined)).rejects.toMatchObject({
			httpStatus: 403,
		})
		expect(await countFor(user, eq(user.id, u.id))).toBe(1)
		// A refused request records nothing, or the account would be closed and the job would delete it.
		expect(await countFor(accountDeletions, eq(accountDeletions.userId, u.id))).toBe(0)

		// Once it has run out, it says nothing about who is asking.
		await db
			.update(session)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(session.id, impersonation))
		await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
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

		const result = await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(DeleteAccountOutput.parse(result)).toEqual({
			ok: true,
			deletedOrganizations: [orgId],
			retainedOrganizations: [],
			appleAccessRemains: false,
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

		const result = await invoke(deleteAccountOp, deps, principalOf(leaving), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
			appleAccessRemains: false,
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
		await invoke(deleteAccountOp, deps, principalOf(leaving), undefined)
		expect(await rolesIn(orgId)).toEqual(
			new Map([
				[older.id, 'member'],
				[admin.id, 'owner'],
			]),
		)

		const second = await addMember(orgId, 'owner', 3000)
		await invoke(deleteAccountOp, deps, principalOf(second), undefined)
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
			[first, second].map((u) => invoke(deleteAccountOp, deps, principalOf(u), undefined)),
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

		const result = await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(result).toEqual({
			ok: true,
			deletedOrganizations: [],
			retainedOrganizations: [orgId],
			appleAccessRemains: false,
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

/** An agent with one of everything that hangs off it. */
async function seedFullAgent(orgId: string, createdBy: string) {
	const id = `agent-${tag()}`
	await db
		.insert(agents)
		.values({ id, organizationId: orgId, name: 'Scout', templateId: 'assistant', createdBy })
	await db
		.insert(agentVersions)
		.values({ id: `agv-${id}`, agentId: id, number: 1, definition: { name: 'Scout' }, createdBy })
	await db.insert(agentWebhookEndpoints).values({
		id: `wh-${id}`,
		agentId: id,
		organizationId: orgId,
		targetUserId: createdBy,
		secretCiphertext: 'x',
		secretIv: 'x',
	})
	await db.insert(agentMcpServerSecrets).values({
		agentId: id,
		serverName: 'docs',
		organizationId: orgId,
		headerName: 'X-Key',
		ciphertext: 'x',
		iv: 'x',
	})
	await db.insert(agentSkills).values({
		id: `skill-${id}`,
		organizationId: orgId,
		agentId: id,
		slug: 'brief',
		title: 'Brief',
		description: 'A skill',
		body: 'Do it.',
	})
	return id
}

const chargeFor = (orgId: string, agentId: string, userId: string) =>
	db.insert(ledgerEntries).values({
		id: `charge-${tag()}`,
		organizationId: orgId,
		kind: 'charge',
		microUsd: -100,
		ref: `charge:${crypto.randomUUID()}`,
		agentId,
		userId,
	})

const listIsolated = (orgId: string, agentId: string, userId: string) => {
	const name = `${agentId}.api:${tag()}.${userId}`
	return db
		.insert(agentInstances)
		.values({ name, agentId, organizationId: orgId, userId })
		.then(() => name)
}

describe('what deleting an account leaves', () => {
	it('reduces an organization with billing history to its ledger', async () => {
		const u = await seedUser('Jane Payer')
		const gone = await seedUser('Former Member')
		const orgId = await seedOrg("Jane Payer's org", u.id, { ledger: true })
		await db
			.update(organization)
			.set({ logo: 'https://img.test/jane.png' })
			.where(eq(organization.id, orgId))
		await db
			.update(orgBilling)
			.set({ timezone: 'America/Denver' })
			.where(eq(orgBilling.organizationId, orgId))
		const agentId = await seedFullAgent(orgId, u.id)
		await chargeFor(orgId, agentId, u.id)
		await chargeFor(orgId, agentId, gone.id)
		const isolated = await listIsolated(orgId, agentId, u.id)
		await db.insert(invitation).values({
			id: `inv-${tag()}`,
			organizationId: orgId,
			email: 'friend@example.com',
			expiresAt: FUTURE(),
			inviterId: gone.id,
		})
		await db.insert(contentReports).values({
			id: `rep-${tag()}`,
			organizationId: orgId,
			reporterId: gone.id,
			conversationId: agentId,
			messageId: 'm1',
			reason: 'other',
			details: 'private words',
		})
		await db
			.insert(pushDevices)
			.values({ id: `pd-${tag()}`, userId: u.id, platform: 'ios', token: tag() })
		await db.insert(pushSubscriptions).values({
			id: `ps-${tag()}`,
			userId: u.id,
			endpoint: `https://push.test/${tag()}`,
			p256dh: 'x',
			auth: 'x',
		})
		await db.insert(notificationPreferences).values({ userId: u.id })
		await db.insert(verification).values([
			{
				id: `v1-${u.id}`,
				identifier: 'hash',
				value: JSON.stringify({ email: u.email }),
				expiresAt: FUTURE(),
			},
			{
				id: `v2-${u.id}`,
				identifier: 'code',
				value: JSON.stringify({ userId: u.id }),
				expiresAt: FUTURE(),
			},
			{
				id: `v3-${u.id}`,
				identifier: 'hash',
				value: JSON.stringify({ email: `x${u.email}` }),
				expiresAt: FUTURE(),
			},
		])

		destroyed.length = 0
		const result = await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(result.retainedOrganizations).toEqual([orgId])
		expect(sorted(destroyed)).toEqual(
			sorted([`${agentId}.${u.id}`, `${agentId}.${gone.id}`, isolated]),
		)

		const inOrg = {
			agents,
			agentSkills,
			agentWebhookEndpoints,
			agentMcpServerSecrets,
			orgProviderKeys,
			invitation,
			contentReports,
			member,
			agentInstances,
		}
		for (const [name, table] of Object.entries(inOrg))
			expect([name, await countFor(table, eq(table.organizationId, orgId))]).toEqual([name, 0])
		expect(await countFor(agentVersions, eq(agentVersions.agentId, agentId))).toBe(0)
		for (const table of [pushDevices, pushSubscriptions, notificationPreferences])
			expect(await countFor(table, eq(table.userId, u.id))).toBe(0)
		const links = await db.select({ id: verification.id }).from(verification)
		expect(links.map((v) => v.id).filter((id) => id.endsWith(u.id))).toEqual([`v3-${u.id}`])

		expect(
			(await db.select().from(organization).where(eq(organization.id, orgId)))[0],
		).toMatchObject({
			name: 'Deleted organization',
			slug: expect.stringMatching(/^deleted-[0-9a-f]{32}$/),
			logo: null,
			metadata: null,
		})
		expect(
			(await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId)))[0],
		).toMatchObject({
			status: 'suspended',
			timezone: 'UTC',
		})
		// The whole ledger, and nothing in it that names anyone.
		const ledger = await db
			.select()
			.from(ledgerEntries)
			.where(eq(ledgerEntries.organizationId, orgId))
		expect(ledger).toHaveLength(3)
		expect(JSON.stringify(ledger)).not.toMatch(/jane|@example|scout/i)
	})

	it('asks GitHub to end the grant, and deletes the account even when GitHub refuses', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const u = await seedUser('GitHub User')
		await db.insert(account).values({
			id: `account-${tag()}`,
			accountId: '123',
			providerId: 'github',
			userId: u.id,
			accessToken: 'gho_secret',
			updatedAt: NOW(),
		})
		const revokeGithubGrant = vi.fn(async () => {
			throw new Error('GitHub is unreachable')
		})

		await invoke(deleteAccountOp, { ...deps, revokeGithubGrant }, principalOf(u), undefined)

		expect(revokeGithubGrant).toHaveBeenCalledExactlyOnceWith('gho_secret')
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(JSON.stringify(logged.mock.calls)).not.toContain('gho_secret')
		logged.mockRestore()
	})

	it('is not blocked by someone who took a slug it could have guessed', async () => {
		const u = await seedUser('Squatted')
		const stays = await seedUser('Squatter')
		const shared = await seedOrg('Squatted', u.id)
		const own = await seedOrg('Own', u.id, { ledger: true })
		await db
			.update(organization)
			.set({ slug: `personal-${u.id.toLowerCase()}` })
			.where(eq(organization.id, shared))
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: shared,
			userId: stays.id,
			role: 'member',
			createdAt: NOW(),
		})
		for (const slug of [`left-${shared}`, `deleted-${own}`]) {
			const taken = await seedOrg('Taken', stays.id)
			await db.update(organization).set({ slug }).where(eq(organization.id, taken))
		}

		await invoke(deleteAccountOp, deps, principalOf(u), undefined)

		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
	})

	it('takes the name and user id off a personal organization that others stay in', async () => {
		const u = await seedUser('Named Owner')
		const stays = await seedUser('Stays')
		// The one they were given, and one from an earlier time whose owner they are no longer.
		const own = await seedOrg('Named Owner', u.id)
		const handedOver = await seedOrg('Named Owner', stays.id)
		await db
			.update(organization)
			.set({ slug: `personal-${u.id.toLowerCase()}` })
			.where(eq(organization.id, own))
		await db
			.update(organization)
			.set({ slug: `personal-${u.id.toLowerCase()}-1a2b3c4d` })
			.where(eq(organization.id, handedOver))
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: own,
			userId: stays.id,
			role: 'member',
			createdAt: NOW(),
		})

		await invoke(deleteAccountOp, deps, principalOf(u), undefined)

		for (const id of [own, handedOver]) {
			const [row] = await db.select().from(organization).where(eq(organization.id, id))
			expect(row).toMatchObject({
				name: 'Shared organization',
				slug: expect.stringMatching(/^left-[0-9a-f]{32}$/),
			})
		}
	})

	it("destroys only the leaver's threads in a shared organization, and keeps its data", async () => {
		const leaving = await seedUser('Leaving Owner')
		const staying = await seedUser('Staying Member')
		const orgId = await seedOrg('Shared', leaving.id, { ledger: true })
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: orgId,
			userId: staying.id,
			role: 'member',
			createdAt: NOW(),
		})
		const agentId = await seedFullAgent(orgId, staying.id)
		const mine = await listIsolated(orgId, agentId, leaving.id)
		const theirs = await listIsolated(orgId, agentId, staying.id)
		await db.insert(orgProviderKeys).values({
			id: `key-${tag()}`,
			organizationId: orgId,
			provider: 'openai',
			ciphertext: 'x',
			iv: 'x',
			last4: '1',
		})

		destroyed.length = 0
		await invoke(deleteAccountOp, deps, principalOf(leaving), undefined)
		expect(sorted(destroyed)).toEqual(sorted([mine, `${agentId}.${leaving.id}`]))
		const kept = {
			agents,
			agentSkills,
			agentWebhookEndpoints,
			agentMcpServerSecrets,
			orgProviderKeys,
			member,
		}
		for (const [name, table] of Object.entries(kept))
			expect([name, await countFor(table, eq(table.organizationId, orgId))]).toEqual([name, 1])
		expect(await countFor(agentInstances, eq(agentInstances.name, theirs))).toBe(1)
		expect((await db.select().from(organization).where(eq(organization.id, orgId)))[0]?.name).toBe(
			'Shared',
		)
		expect(
			(await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId)))[0]?.status,
		).toBe('active')
	})

	it('destroys threads in an organization the user had already left', async () => {
		const owner = await seedUser('Owner')
		const u = await seedUser('Former Member')
		const orgId = await seedOrg('Shared', owner.id)
		const agentId = await seedFullAgent(orgId, owner.id)
		await chargeFor(orgId, agentId, u.id)
		destroyed.length = 0
		await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(destroyed).toEqual([`${agentId}.${u.id}`])
		expect(await countFor(agents, eq(agents.id, agentId))).toBe(1)
	})

	it('keeps the account when an instance cannot be destroyed, and finishes on a retry', async () => {
		const u = await seedUser('Retrying')
		const staying = await seedUser('Staying Member')
		const own = await seedOrg('Personal', u.id, { ledger: true })
		const shared = await seedOrg('Shared', staying.id)
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: shared,
			userId: u.id,
			role: 'member',
			createdAt: NOW(),
		})
		const ownAgent = await seedFullAgent(own, u.id)
		const sharedAgent = await seedFullAgent(shared, staying.id)
		await seedCredentials(u.id)
		const all = [`${ownAgent}.${u.id}`, `${sharedAgent}.${u.id}`]

		// Destroys one, then fails.
		const failing = {
			db,
			destroyInstances: async ({ names }: { names: string[] }) => {
				await destroyInstances({ names: names.slice(0, 1) })
				throw new Error('hare-agents unreachable')
			},
		}
		destroyed.length = 0
		await expect(invoke(deleteAccountOp, failing, principalOf(u), undefined)).rejects.toMatchObject(
			{
				httpStatus: 409,
				message: expect.stringContaining('being deleted'),
			},
		)
		expect(await countFor(user, eq(user.id, u.id))).toBe(1)
		// The account is closed from the moment it is recorded.
		expect(await countFor(session, eq(session.userId, u.id))).toBe(0)
		expect(await countFor(agentInstances, eq(agentInstances.userId, u.id))).toBe(1)

		await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(sorted(destroyed)).toEqual(sorted(all))
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(await countFor(agentInstances, eq(agentInstances.userId, u.id))).toBe(0)
	})

	it.each([
		['an organization that goes with them', false],
		['one kept for its billing history', true],
	])('deletes an archived agent and its thread in %s', async (_, ledger) => {
		const u = await seedUser('Archiver')
		const orgId = await seedOrg('Personal', u.id, { ledger })
		const agentId = await seedFullAgent(orgId, u.id)
		await db.update(agents).set({ archivedAt: NOW() }).where(eq(agents.id, agentId))

		destroyed.length = 0
		await invoke(deleteAccountOp, deps, principalOf(u), undefined)

		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(await countFor(agents, eq(agents.id, agentId))).toBe(0)
		expect(await countFor(agentVersions, eq(agentVersions.agentId, agentId))).toBe(0)
		expect(await countFor(agentWebhookEndpoints, eq(agentWebhookEndpoints.agentId, agentId))).toBe(
			0,
		)
		expect(await countFor(agentSkills, eq(agentSkills.agentId, agentId))).toBe(0)
		expect(await countFor(agentMcpServerSecrets, eq(agentMcpServerSecrets.agentId, agentId))).toBe(
			0,
		)
		expect(destroyed).toContain(`${agentId}.${u.id}`)
	})

	it("keeps a shared organization's archived agent, and destroys the leaver's thread with it", async () => {
		const u = await seedUser('Archive Leaver')
		const staying = await seedUser('Archive Stayer')
		const shared = await seedOrg('Shared', staying.id)
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: shared,
			userId: u.id,
			role: 'member',
			createdAt: NOW(),
		})
		const agentId = await seedFullAgent(shared, staying.id)
		const theirs = await listIsolated(shared, agentId, u.id)
		const others = await listIsolated(shared, agentId, staying.id)
		await db.update(agents).set({ archivedAt: NOW() }).where(eq(agents.id, agentId))

		destroyed.length = 0
		await invoke(deleteAccountOp, deps, principalOf(u), undefined)

		expect(await countFor(agents, eq(agents.id, agentId))).toBe(1)
		expect(destroyed).toContain(theirs)
		expect(destroyed).not.toContain(others)
	})

	it('refuses an archived agent as closing once its organization is', async () => {
		const u = await seedUser('Closing Archiver')
		const staying = await seedUser('Other Archiver')
		const own = await seedOrg('Personal', u.id)
		const shared = await seedOrg('Shared', staying.id)
		const mine = await seedFullAgent(own, u.id)
		const theirs = await seedFullAgent(shared, staying.id)
		await db
			.update(agents)
			.set({ archivedAt: NOW() })
			.where(inArray(agents.id, [mine, theirs]))
		const gate = (orgId: string, agentId: string) =>
			evaluateSpendGate(db, { orgId, agentId, agentCapMicroUsd: null, unbilled: true })

		await recordAccountDeletion(db, u.id)

		expect(await gate(own, mine)).toMatchObject({ refusal: { code: 'account_closing' } })
		expect(await gate(shared, theirs)).toMatchObject({ refusal: { code: 'agent_archived' } })
		await completeAccountDeletion(db, u.id)
	})

	it('destroys an agent and an organization made while the account is being deleted', async () => {
		const u = await seedUser('Busy Tab')
		const orgId = await seedOrg('Personal', u.id, { ledger: true })
		const first = await seedFullAgent(orgId, u.id)
		let late: { orgId: string; agentId: string; lateAgent: string } | undefined
		destroyed.length = 0
		const result = await invoke(
			deleteAccountOp,
			{
				db,
				destroyInstances: async (input: { names: string[] }) => {
					if (!late) {
						const lateOrg = await seedOrg('Late', u.id)
						late = {
							orgId: lateOrg,
							agentId: await seedFullAgent(lateOrg, u.id),
							lateAgent: await seedFullAgent(orgId, u.id),
						}
					}
					return destroyInstances(input)
				},
			},
			principalOf(u),
			undefined,
		)
		expect(sorted(destroyed)).toEqual(
			sorted([first, late!.agentId, late!.lateAgent].map((id) => `${id}.${u.id}`)),
		)
		expect(result).toMatchObject({
			deletedOrganizations: [late!.orgId],
			retainedOrganizations: [orgId],
		})
		expect(await countFor(agents, eq(agents.organizationId, orgId))).toBe(0)
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
	})

	it("finishes former members' threads when someone joins between two attempts", async () => {
		const u = await seedUser('Owner')
		const gone = await seedUser('Former Member')
		const joiner = await seedUser('Joiner')
		const orgId = await seedOrg('Personal', u.id, { ledger: true })
		const agentId = await seedFullAgent(orgId, u.id)
		await chargeFor(orgId, agentId, gone.id)
		const failing = {
			db,
			destroyInstances: async () => {
				throw new Error('hare-agents unreachable')
			},
		}
		await expect(invoke(deleteAccountOp, failing, principalOf(u), undefined)).rejects.toMatchObject(
			{ httpStatus: 409 },
		)
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: orgId,
			userId: joiner.id,
			role: 'member',
			createdAt: NOW(),
		})
		destroyed.length = 0
		await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(sorted(destroyed)).toEqual(sorted([`${agentId}.${u.id}`, `${agentId}.${gone.id}`]))
		expect(await countFor(member, eq(member.organizationId, orgId))).toBe(1)
	})

	it('destroys the thread of a member who was removed without ever being charged', async () => {
		const owner = await seedUser('Owner')
		const u = await seedUser('Uploader')
		const orgId = await seedOrg('Shared', owner.id)
		const agentId = await seedFullAgent(orgId, owner.id)
		const memberId = `member-${tag()}`
		await db.insert(member).values({
			id: memberId,
			organizationId: orgId,
			userId: u.id,
			role: 'member',
			createdAt: NOW(),
		})
		await invoke(
			removeMemberOp,
			{ db },
			{ ...principalOf(owner), activeOrganizationId: orgId },
			{ memberId },
			orgId,
		)
		expect(await countFor(member, eq(member.userId, u.id))).toBe(0)
		destroyed.length = 0
		await invoke(deleteAccountOp, deps, principalOf(u), undefined)
		expect(destroyed).toEqual([`${agentId}.${u.id}`])
	})

	describe('Sign in with Apple', () => {
		const appleUser = async (tokens: { web?: string; app?: string | null }) => {
			const u = await seedUser('Apple User')
			const appleId = `sub-${tag()}`
			await db.insert(account).values({
				id: `account-${tag()}`,
				accountId: appleId,
				providerId: 'apple',
				userId: u.id,
				refreshToken: tokens.web ?? null,
				createdAt: NOW(),
				updatedAt: NOW(),
			})
			if (tokens.app !== undefined)
				await db
					.insert(appleTokens)
					.values({ userId: u.id, appleId, client: 'app', refreshToken: tokens.app })
			return u
		}

		it('revokes the website and app tokens once the account is gone', async () => {
			const u = await appleUser({ web: 'web-token', app: 'app-token' })
			let usersLeft = -1
			let asked: unknown
			const result = await invoke(
				deleteAccountOp,
				{
					...deps,
					revokeAppleTokens: async (tokens) => {
						asked = tokens
						usersLeft = await countFor(user, eq(user.id, u.id))
						return true
					},
				},
				principalOf(u),
				undefined,
			)
			expect(asked).toEqual([
				{ client: 'app', refreshToken: 'app-token' },
				{ client: 'web', refreshToken: 'web-token' },
			])
			expect(usersLeft).toBe(0)
			expect(result.appleAccessRemains).toBe(false)
			expect(await countFor(appleTokens, eq(appleTokens.userId, u.id))).toBe(0)
		})

		it.each([
			['Apple refuses', { app: 'app-token' }, async (): Promise<boolean> => false],
			[
				'Apple cannot be reached',
				{ app: 'app-token' },
				async (): Promise<boolean> => {
					throw new Error('network')
				},
			],
			['no token was stored', {}, async (): Promise<boolean> => true],
			[
				'one of two is missing',
				{ web: 'web-token', app: null },
				async (): Promise<boolean> => true,
			],
		])('deletes the account and says so when %s', async (_, tokens, revokeAppleTokens) => {
			const u = await appleUser(tokens)
			const result = await invoke(
				deleteAccountOp,
				{ ...deps, revokeAppleTokens },
				principalOf(u),
				undefined,
			)
			expect(result).toMatchObject({ ok: true, appleAccessRemains: true })
			expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		})

		it('still knows of access that unlinking could not end', async () => {
			const u = await appleUser({ app: 'app-token' })
			await db.delete(account).where(eq(account.userId, u.id))
			const result = await invoke(
				deleteAccountOp,
				{ ...deps, revokeAppleTokens: async () => false },
				principalOf(u),
				undefined,
			)
			expect(result.appleAccessRemains).toBe(true)
		})

		it('finishes the deletion when the Apple tokens cannot be read', async () => {
			const u = await appleUser({ app: 'app-token' })
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
			await env.DB.exec('alter table apple_tokens rename column client to client_away')
			try {
				const result = await invoke(deleteAccountOp, deps, principalOf(u), undefined)
				expect(result).toMatchObject({ ok: true, appleAccessRemains: true })
				expect(await countFor(user, eq(user.id, u.id))).toBe(0)
			} finally {
				await env.DB.exec('alter table apple_tokens rename column client_away to client')
				logged.mockRestore()
			}
		})

		it('does not revoke when the deletion itself fails', async () => {
			const u = await appleUser({ app: 'app-token' })
			const orgId = await seedOrg('Personal', u.id)
			await seedFullAgent(orgId, u.id)
			const revokeAppleTokens = vi.fn(async () => true)
			const destroyInstances = async () => {
				throw new Error('hare-agents unreachable')
			}
			await expect(
				invoke(
					deleteAccountOp,
					{ db, destroyInstances, revokeAppleTokens },
					principalOf(u),
					undefined,
				),
			).rejects.toMatchObject({ httpStatus: 409 })
			expect(revokeAppleTokens).not.toHaveBeenCalled()
			expect(await countFor(appleTokens, eq(appleTokens.userId, u.id))).toBe(1)
		})

		it('says nothing about Apple to someone who never used it', async () => {
			const u = await seedUser('GitHub User')
			const result = await invoke(deleteAccountOp, deps, principalOf(u), undefined)
			expect(result.appleAccessRemains).toBe(false)
		})
	})

	it('destroys every thread when the last two members delete their accounts at once', async () => {
		const first = await seedUser('First')
		const second = await seedUser('Second')
		const orgId = await seedOrg('Pair', first.id, { ledger: true })
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: orgId,
			userId: second.id,
			role: 'member',
			createdAt: NOW(),
		})
		const agentId = await seedFullAgent(orgId, first.id)
		destroyed.length = 0
		await Promise.all(
			[first, second].map((u) => invoke(deleteAccountOp, deps, principalOf(u), undefined)),
		)
		expect(new Set(destroyed)).toEqual(
			new Set([`${agentId}.${first.id}`, `${agentId}.${second.id}`]),
		)
		expect(await countFor(agents, eq(agents.organizationId, orgId))).toBe(0)
		expect(await countFor(member, eq(member.organizationId, orgId))).toBe(0)
		expect((await db.select().from(organization).where(eq(organization.id, orgId)))[0]?.name).toBe(
			'Deleted organization',
		)
	})
})

describe('a deletion that stops halfway', () => {
	const HOUR = 60 * 60 * 1000
	/** The job's deps, with the clock moved on. */
	const later = (hours: number, extra: object = {}) => ({
		...deps,
		...extra,
		now: () => Date.now() + hours * HOUR,
	})
	const recordOf = async (userId: string) =>
		(await db.select().from(accountDeletions).where(eq(accountDeletions.userId, userId)))[0]

	/** Someone with an organization of their own, and a place in another person's. */
	async function leaving() {
		const u = await seedUser('Leaving')
		const staying = await seedUser('Staying Member')
		const own = await seedOrg('Personal', u.id)
		const shared = await seedOrg('Shared', staying.id)
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: shared,
			userId: u.id,
			role: 'member',
			createdAt: NOW(),
		})
		await seedFullAgent(own, u.id)
		const sharedAgent = await seedFullAgent(shared, staying.id)
		await seedCredentials(u.id)
		await seedCredentials(staying.id)
		return { u, staying, own, shared, sharedAgent }
	}

	/** What the member who stays has, which no deletion of the other's may change. */
	const belongingsOf = async (people: Awaited<ReturnType<typeof leaving>>) => ({
		user: await countFor(user, eq(user.id, people.staying.id)),
		session: await countFor(session, eq(session.userId, people.staying.id)),
		member: await countFor(member, eq(member.userId, people.staying.id)),
		organization: await countFor(organization, eq(organization.id, people.shared)),
		agent: await countFor(agents, eq(agents.id, people.sharedAgent)),
	})

	/** Makes one statement fail until the returned function is called. */
	async function breakStatement(on: string) {
		await env.DB.exec(
			`create trigger stop_here before ${on} begin select raise(abort, 'stopped here'); end`,
		)
		return () => env.DB.exec('drop trigger stop_here')
	}

	const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

	// A run takes only a few, so those that other tests left would crowd out the one under test.
	beforeEach(async () => {
		await db.delete(accountDeletions)
	})

	it.each([
		['leaving the shared organization', 'delete on member', 'requested'],
		['deleting its agents', 'delete on agents', 'left_organizations'],
		['destroying the chats', null, 'deleted_agents'],
		['deleting the user', 'delete on user', 'destroyed_instances'],
		['closing the organization', 'delete on organization', 'destroyed_instances'],
	])('is finished by the job when %s fails', async (_, statement, reached) => {
		const logged = quiet()
		const people = await leaving()
		const { u, own, shared } = people
		const before = await belongingsOf(people)
		const repair = statement ? await breakStatement(statement) : undefined
		const stopping = statement
			? deps
			: {
					db,
					destroyInstances: async () => {
						throw new Error('hare-agents unreachable')
					},
				}
		try {
			await expect(
				invoke(deleteAccountOp, stopping, principalOf(u), undefined),
			).rejects.toMatchObject({ httpStatus: 409 })
		} finally {
			await repair?.()
		}
		expect(await recordOf(u.id)).toMatchObject({ step: reached, attempts: 0, claimedUntil: null })
		expect((await recordOf(u.id))?.lastError).not.toContain(u.email)

		// Left to the person for a while first.
		await finishAccountDeletions(deps)
		expect(await countFor(user, eq(user.id, u.id))).toBe(1)
		await finishAccountDeletions(later(1))

		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(await countFor(organization, eq(organization.id, own))).toBe(0)
		expect(await countFor(member, eq(member.organizationId, shared))).toBe(1)
		expect(await countFor(agentInstances, eq(agentInstances.userId, u.id))).toBe(0)
		expect(await recordOf(u.id)).toBeUndefined()
		expect(await belongingsOf(people)).toEqual(before)
		logged.mockRestore()
	})

	it('keeps the Apple tokens until Apple confirms, then drops the record', async () => {
		const u = await seedUser('Apple')
		const appleId = `sub-${tag()}`
		await db.insert(appleTokens).values({ userId: u.id, appleId, client: 'app', refreshToken: 't' })
		const refusing = { ...deps, revokeAppleTokens: async () => false }
		const result = await invoke(deleteAccountOp, refusing, principalOf(u), undefined)
		expect(result.appleAccessRemains).toBe(true)
		expect(await recordOf(u.id)).toMatchObject({
			step: 'account_deleted',
			pendingAccess: [{ provider: 'apple', appleId, client: 'app', refreshToken: 't' }],
		})

		const revokeAppleTokens = vi.fn(async () => true)
		await finishAccountDeletions(later(1, { revokeAppleTokens }))
		expect(revokeAppleTokens).toHaveBeenCalledWith([{ client: 'app', refreshToken: 't' }])
		expect(await recordOf(u.id)).toBeUndefined()
	})

	it('leaves alone an account made again with the same email and Apple Account', async () => {
		const u = await seedUser('First Time')
		const appleId = `sub-${tag()}`
		await db.insert(appleTokens).values({ userId: u.id, appleId, client: 'app', refreshToken: 't' })
		await invoke(
			deleteAccountOp,
			{ ...deps, revokeAppleTokens: async () => false },
			principalOf(u),
			undefined,
		)

		const again = `user-${tag()}`
		await db.insert(user).values({ id: again, name: 'Again', email: u.email, emailVerified: true })
		const org = await seedOrg('Personal', again)
		await seedCredentials(again)
		await db.insert(account).values({
			id: `account-${tag()}`,
			accountId: appleId,
			providerId: 'apple',
			userId: again,
			updatedAt: NOW(),
		})
		await db.insert(appleTokens).values({ userId: again, appleId, client: 'app' })
		await db.insert(verification).values({
			id: `verification-${tag()}`,
			identifier: u.email,
			value: JSON.stringify({ email: u.email }),
			expiresAt: FUTURE(),
		})

		const revokeAppleTokens = vi.fn(async () => true)
		await finishAccountDeletions(later(1, { revokeAppleTokens }))
		// Revoking would end the new account's access too.
		expect(revokeAppleTokens).not.toHaveBeenCalled()
		expect(await recordOf(u.id)).toBeUndefined()
		expect(await countFor(user, eq(user.id, again))).toBe(1)
		expect(await countFor(session, eq(session.userId, again))).toBe(1)
		expect(await countFor(organization, eq(organization.id, org))).toBe(1)
		expect(await countFor(verification, eq(verification.identifier, u.email))).toBe(1)
	})

	it('revokes though an account that unlinked the same Apple Account still has a row', async () => {
		const u = await seedUser('Linker')
		const earlier = await seedUser('Unlinked Earlier')
		const appleId = `sub-${tag()}`
		await db.insert(appleTokens).values([
			{ userId: earlier.id, appleId, client: 'app' },
			{ userId: u.id, appleId, client: 'app', refreshToken: 't' },
		])
		const revokeAppleTokens = vi.fn(async () => true)
		await invoke(deleteAccountOp, { ...deps, revokeAppleTokens }, principalOf(u), undefined)
		expect(revokeAppleTokens).toHaveBeenCalledWith([{ client: 'app', refreshToken: 't' }])
	})

	it('says the deletion is still coming when it fails right after being recorded', async () => {
		const logged = quiet()
		const u = await seedUser('Unclaimed')
		await db.insert(accountDeletions).values({ userId: u.id })
		// Recording again updates the row too, so only the claim is refused.
		const repair = await breakStatement(
			'update of claimed_until on account_deletions when new.claimed_until is not null',
		)
		try {
			await expect(invoke(deleteAccountOp, deps, principalOf(u), undefined)).rejects.toMatchObject({
				httpStatus: 409,
				message: expect.stringContaining('being deleted'),
			})
		} finally {
			await repair()
		}
		logged.mockRestore()
	})

	it('moves the next turn before a run, so that one that dies waits too', async () => {
		const u = await seedUser('Deferred')
		await seedFullAgent(await seedOrg('Personal', u.id), u.id)
		await db.insert(accountDeletions).values({ userId: u.id })
		const started = Date.now()
		let during: number | undefined
		await finishAccountDeletions({
			db,
			destroyInstances: async (input) => {
				during = (await recordOf(u.id))?.nextAttemptAt.getTime()
				return destroyInstances(input)
			},
		})
		expect(during).toBeGreaterThan(started + HOUR / 2)
	})

	it('ends sessions and tokens, starts no turn and takes no credit while it is pending', async () => {
		const u = await seedUser('Closing')
		const staying = await seedUser('Staying Member')
		const own = await seedOrg('Personal', u.id)
		const shared = await seedOrg('Shared', staying.id)
		await db.insert(member).values({
			id: `member-${tag()}`,
			organizationId: shared,
			userId: u.id,
			role: 'member',
			createdAt: NOW(),
		})
		const agentId = await seedFullAgent(own, u.id)
		const sharedAgent = await seedFullAgent(shared, staying.id)
		await seedCredentials(u.id)
		const gate = (orgId: string, agent: string) =>
			evaluateSpendGate(db, { orgId, agentId: agent, agentCapMicroUsd: null, unbilled: true })
		expect(await gate(own, agentId)).toMatchObject({ action: 'allow' })

		await recordAccountDeletion(db, u.id)

		expect(await countFor(session, eq(session.userId, u.id))).toBe(0)
		expect(await countFor(oauthAccessToken, eq(oauthAccessToken.userId, u.id))).toBe(0)
		expect(await countFor(oauthRefreshToken, eq(oauthRefreshToken.userId, u.id))).toBe(0)
		// Even on their own key: nobody will be there to use the answer.
		expect(await gate(own, agentId)).toMatchObject({ refusal: { code: 'account_closing' } })
		// Others still belong to this one.
		expect(await gate(shared, sharedAgent)).toMatchObject({ action: 'allow' })
		await completeAccountDeletion(db, u.id)
	})

	it('stops nobody else when the record cannot be looked up', async () => {
		const logged = quiet()
		const u = await seedUser('Bystander')
		const own = await seedOrg('Personal', u.id)
		const agentId = await seedFullAgent(own, u.id)
		await env.DB.exec('alter table account_deletions rename to account_deletions_away')
		try {
			expect(await isAccountClosing(db, u.id)).toBe(false)
			expect(
				await evaluateSpendGate(db, {
					orgId: own,
					agentId,
					agentCapMicroUsd: null,
					unbilled: true,
				}),
			).toMatchObject({ action: 'allow' })
		} finally {
			await env.DB.exec('alter table account_deletions_away rename to account_deletions')
			logged.mockRestore()
		}
	})

	it('is worked on by one run at a time', async () => {
		const u = await seedUser('Twice')
		await seedFullAgent(await seedOrg('Personal', u.id), u.id)
		let release = () => {}
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		const slow = vi.fn(async (input: { names: string[] }) => {
			await held
			return destroyInstances(input)
		})
		const first = invoke(deleteAccountOp, { db, destroyInstances: slow }, principalOf(u), undefined)
		await vi.waitFor(() => expect(slow).toHaveBeenCalled())

		await expect(invoke(deleteAccountOp, deps, principalOf(u), undefined)).rejects.toMatchObject({
			httpStatus: 409,
			message: expect.stringContaining('being deleted'),
		})
		destroyed.length = 0
		await finishAccountDeletions(deps)
		expect(destroyed).toEqual([])
		release()
		await first
		expect(slow).toHaveBeenCalledOnce()
	})

	it('is picked up after a run that died holding it', async () => {
		const u = await seedUser('Died')
		await db
			.insert(accountDeletions)
			.values({ userId: u.id, claimedUntil: new Date(Date.now() + HOUR / 3) })
		await finishAccountDeletions(deps)
		expect(await countFor(user, eq(user.id, u.id))).toBe(1)
		await finishAccountDeletions(later(1))
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
	})

	it('waits longer after each failure, then raises an error, and starts over when asked', async () => {
		const logged = quiet()
		const u = await seedUser('Stuck')
		const appleId = `sub-${tag()}`
		await db.insert(appleTokens).values({ userId: u.id, appleId, client: 'app', refreshToken: 't' })
		await invoke(
			deleteAccountOp,
			{ ...deps, revokeAppleTokens: async () => false },
			principalOf(u),
			undefined,
		)
		const revokeAppleTokens = vi.fn(async () => false)
		let hours = 1
		const waits: number[] = []
		for (let run = 0; run < MAX_DELETION_ATTEMPTS; run++) {
			const at = later(hours, { revokeAppleTokens })
			await finishAccountDeletions(at)
			const wait = Math.round(((await recordOf(u.id))!.nextAttemptAt.getTime() - at.now()) / HOUR)
			waits.push(wait)
			hours += wait
		}
		expect(waits).toEqual([1, 2, 4, 8, 16, 24, 24, 24, 24, 24])
		const dropped = [
			{ provider: 'apple', appleId, client: 'app', refreshToken: null, dropped: true },
		]
		expect(await recordOf(u.id)).toMatchObject({
			pendingAccess: dropped,
			failedAt: expect.any(Date),
		})
		// With the token gone there is nothing to revoke with, and that is not the same as revoked.
		await finishAccountDeletions(later(hours + 100, { revokeAppleTokens }))
		expect(await recordOf(u.id)).toMatchObject({ pendingAccess: dropped })
		expect(revokeAppleTokens).toHaveBeenCalledTimes(MAX_DELETION_ATTEMPTS)
		expect(logged).toHaveBeenCalledWith(
			'Account deletions that need a person to look',
			expect.stringContaining(u.id),
		)

		await recordAccountDeletion(db, u.id)
		expect(await recordOf(u.id)).toMatchObject({ attempts: 0, failedAt: null })
		await completeAccountDeletion(db, u.id)
		logged.mockRestore()
	})

	it('goes on trying once a day after the last quick try, until it finishes', async () => {
		const logged = quiet()
		const u = await seedUser('Daily')
		await db.insert(accountDeletions).values({
			userId: u.id,
			attempts: MAX_DELETION_ATTEMPTS - 1,
			pendingAccess: [{ provider: 'apple', appleId: 'sub', client: 'app', refreshToken: 'sealed' }],
		})
		const failing = {
			destroyInstances: async () => {
				throw new Error('hare-agents unreachable')
			},
		}
		await db.insert(agentInstances).values({
			name: `left.${u.id}`,
			agentId: 'left',
			organizationId: 'left',
			userId: u.id,
		})
		for (const hours of [1, 25, 49]) {
			const at = later(hours, failing)
			logged.mockClear()
			await finishAccountDeletions(at)
			const record = await recordOf(u.id)
			expect(record).toMatchObject({
				pendingAccess: [{ provider: 'apple', refreshToken: null, dropped: true }],
				failedAt: expect.any(Date),
			})
			expect(Math.round((record!.nextAttemptAt.getTime() - at.now()) / HOUR)).toBe(24)
			expect(logged).toHaveBeenCalledWith(
				'Account deletions that need a person to look',
				expect.stringContaining(u.id),
			)
		}
		await finishAccountDeletions(later(73))
		expect(await recordOf(u.id)).toBeUndefined()
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		logged.mockRestore()
	})

	const githubUser = async (name: string, githubId = `gh-${tag()}`) => {
		const u = await seedUser(name)
		await db.insert(account).values({
			id: `account-${tag()}`,
			accountId: githubId,
			providerId: 'github',
			userId: u.id,
			accessToken: 'gho_secret',
			updatedAt: NOW(),
		})
		return { u, githubId }
	}
	const githubDown = async () => {
		throw Object.assign(new Error('GitHub answered 503'), { status: 503 })
	}

	it('asks GitHub again until it ends the grant, logging its status and never the token', async () => {
		const logged = quiet()
		const { u, githubId } = await githubUser('GitHub Down')
		await invoke(
			deleteAccountOp,
			{ ...deps, revokeGithubGrant: githubDown },
			principalOf(u),
			undefined,
		)
		expect(await countFor(user, eq(user.id, u.id))).toBe(0)
		expect(await recordOf(u.id)).toMatchObject({
			step: 'account_deleted',
			lastError: 'GitHub did not confirm',
			pendingAccess: [{ provider: 'github', githubId, githubToken: 'gho_secret' }],
		})
		expect(JSON.stringify(logged.mock.calls)).toContain('503')
		expect(JSON.stringify(logged.mock.calls)).not.toContain('gho_secret')

		const revokeGithubGrant = vi.fn(async () => {})
		await finishAccountDeletions(later(1, { revokeGithubGrant }))
		expect(revokeGithubGrant).toHaveBeenCalledExactlyOnceWith('gho_secret')
		expect(await recordOf(u.id)).toBeUndefined()
		logged.mockRestore()
	})

	it('drops the GitHub token after the last quick try', async () => {
		const logged = quiet()
		// The account is gone and only GitHub is left.
		const u = { id: `gone-${tag()}` }
		await db.insert(accountDeletions).values({
			userId: u.id,
			step: 'account_deleted',
			attempts: MAX_DELETION_ATTEMPTS - 1,
			pendingAccess: [{ provider: 'github', githubId: 'never', githubToken: 'gho_secret' }],
		})
		const revokeGithubGrant = vi.fn(githubDown)
		await finishAccountDeletions(later(1, { revokeGithubGrant }))
		const dropped = [{ provider: 'github', githubId: 'never', githubToken: null, dropped: true }]
		expect(await recordOf(u.id)).toMatchObject({
			pendingAccess: dropped,
			failedAt: expect.any(Date),
		})
		await finishAccountDeletions(later(100, { revokeGithubGrant }))
		expect(await recordOf(u.id)).toMatchObject({ pendingAccess: dropped })
		expect(revokeGithubGrant).toHaveBeenCalledOnce()
		await completeAccountDeletion(db, u.id)
		logged.mockRestore()
	})

	it('forgets a provider that confirmed, so only the other one is ever reported', async () => {
		const logged = quiet()
		const u = { id: `gone-${tag()}` }
		await db.insert(accountDeletions).values({
			userId: u.id,
			step: 'account_deleted',
			pendingAccess: [
				{ provider: 'apple', appleId: `sub-${tag()}`, client: 'app', refreshToken: 't' },
				{ provider: 'github', githubId: `gh-${tag()}`, githubToken: 'gho_secret' },
			],
		})
		await finishAccountDeletions(
			later(1, { revokeAppleTokens: async () => true, revokeGithubGrant: githubDown }),
		)
		expect(await recordOf(u.id)).toMatchObject({
			lastError: 'GitHub did not confirm',
			pendingAccess: [{ provider: 'github' }],
		})
		expect((await recordOf(u.id))?.pendingAccess).toHaveLength(1)
		await completeAccountDeletion(db, u.id)
		logged.mockRestore()
	})

	it('leaves the grant alone once that GitHub account signs in to a newer Hare account', async () => {
		const logged = quiet()
		const { u, githubId } = await githubUser('GitHub Before')
		await invoke(
			deleteAccountOp,
			{ ...deps, revokeGithubGrant: githubDown },
			principalOf(u),
			undefined,
		)
		await githubUser('GitHub Again', githubId)

		const revokeGithubGrant = vi.fn(async () => {})
		await finishAccountDeletions(later(1, { revokeGithubGrant }))
		expect(revokeGithubGrant).not.toHaveBeenCalled()
		expect(await recordOf(u.id)).toBeUndefined()
		logged.mockRestore()
	})

	it('never takes an account nobody asked to delete', async () => {
		const u = await seedUser('Not Asking')
		// As a failed deletion from before requests were recorded would look.
		await db.insert(agentInstances).values({
			name: `gone.${u.id}`,
			agentId: 'gone',
			organizationId: 'gone',
			userId: u.id,
		})
		await finishAccountDeletions(later(24 * 365))
		expect(await countFor(user, eq(user.id, u.id))).toBe(1)
		await db.delete(agentInstances).where(eq(agentInstances.userId, u.id))
	})
})

describe('DELETE /api/v1/me', () => {
	it('returns 200 with the deleteAccount result for an authenticated user', async () => {
		const u = await seedUser('Route User')
		const orgId = await seedOrg('Personal', u.id)
		await seedCredentials(u.id)
		const app = createApi({
			...deps,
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
			appleAccessRemains: false,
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
