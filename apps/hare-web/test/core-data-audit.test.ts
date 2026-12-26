import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createConnectTokenOp,
	createOrRotateWebhookEndpointOp,
	deleteWebhookEndpointOp,
	generatePushSubscriptionKeys,
	invoke,
	OperationError,
	type Principal,
	revokeConnectedAppOp,
	setWebhookEndpointEnabledOp,
	subscribePushOp,
} from '@hare/core'
import { createDb, ensureFreshCatalog, offeredModels } from '@hare/data'
import {
	oauthAccessToken,
	oauthClient,
	oauthConsent,
	oauthRefreshToken,
} from '@hare/data/auth-schema'
import { agents, pushSubscriptions } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

function principalFor(
	u: { id: string; name: string; email: string },
	opts?: { activeOrganizationId?: string | null; scopedOrganizationId?: string | null },
): Principal {
	return {
		user: { id: u.id, name: u.name, email: u.email, image: null },
		activeOrganizationId: opts?.activeOrganizationId,
		scopedOrganizationId: opts?.scopedOrganizationId,
		isPlatformAdmin: async () => false,
	}
}

describe('packages/core and packages/data bug & race-condition audit', () => {
	it('createConnectTokenOp rejects cross-org agentId when activeOrganizationId is set', async () => {
		const ownerA = await signUp('audit-ct-a@example.com')
		const { organizationId: orgA } = await requireMember({ auth, headers: ownerA.headers })
		const agentA = `agent-${crypto.randomUUID()}`
		await db.insert(agents).values({
			id: agentA,
			organizationId: orgA,
			name: 'Agent A',
			templateId: 'assistant',
		})

		const ownerB = await signUp('audit-ct-b@example.com')
		const { organizationId: orgB } = await requireMember({ auth, headers: ownerB.headers })

		let signedPayload: Record<string, unknown> | null = null
		const deps = {
			db,
			signConnectToken: async (input: {
				userId: string
				organizationId: string
				agentId: string
			}) => {
				signedPayload = input
				return { token: 'tok', agent: 'hare-chat' as const, name: `${input.agentId}.${input.userId}` }
			},
		}

		// User B has activeOrganizationId = orgB and tries to mint a connect token for Org A's agent.
		await expect(
			invoke(
				createConnectTokenOp,
				deps,
				principalFor(ownerB.user, { activeOrganizationId: orgB }),
				{ agentId: agentA },
			),
		).rejects.toMatchObject({ httpStatus: 404 })
		expect(signedPayload).toBeNull()

		// Scoped token for orgB cannot mint a connect token for Org A's agent either.
		await expect(
			invoke(
				createConnectTokenOp,
				deps,
				principalFor(ownerA.user, { activeOrganizationId: null, scopedOrganizationId: orgB }),
				{ agentId: agentA },
			),
		).rejects.toMatchObject({ httpStatus: 403 })
		expect(signedPayload).toBeNull()
	})

	it('subscribePushOp handles concurrent same-user and cross-user registrations atomically without 500s', async () => {
		const alice = await signUp('audit-push-alice@example.com')
		const bob = await signUp('audit-push-bob@example.com')
		const keys1 = await generatePushSubscriptionKeys()
		const keys2 = await generatePushSubscriptionKeys()

		// Same-user concurrent subscribe for the exact same endpoint must both resolve cleanly.
		const sameUserEndpoint = `https://push.example.com/sub/same-${crypto.randomUUID()}`
		await expect(
			Promise.all([
				invoke(subscribePushOp, { db }, principalFor(alice.user), {
					endpoint: sameUserEndpoint,
					p256dh: keys1.p256dh,
					auth: keys1.auth,
				}),
				invoke(subscribePushOp, { db }, principalFor(alice.user), {
					endpoint: sameUserEndpoint,
					p256dh: keys2.p256dh,
					auth: keys2.auth,
				}),
			]),
		).resolves.toHaveLength(2)

		const rows = await db
			.select()
			.from(pushSubscriptions)
			.where(eq(pushSubscriptions.endpoint, sameUserEndpoint))
		expect(rows).toHaveLength(1)
		expect(rows[0]?.userId).toBe(alice.user.id)

		// Cross-user concurrent subscribe for the same endpoint: one succeeds, the other gets CONFLICT (409), never a raw SQLite constraint error.
		const crossUserEndpoint = `https://push.example.com/sub/cross-${crypto.randomUUID()}`
		const settled = await Promise.allSettled([
			invoke(subscribePushOp, { db }, principalFor(alice.user), {
				endpoint: crossUserEndpoint,
				p256dh: keys1.p256dh,
				auth: keys1.auth,
			}),
			invoke(subscribePushOp, { db }, principalFor(bob.user), {
				endpoint: crossUserEndpoint,
				p256dh: keys2.p256dh,
				auth: keys2.auth,
			}),
		])
		const fulfilled = settled.filter((r) => r.status === 'fulfilled')
		const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
		expect(fulfilled).toHaveLength(1)
		expect(rejected).toHaveLength(1)
		expect(rejected[0]?.reason).toBeInstanceOf(OperationError)
		expect((rejected[0]?.reason as OperationError).status).toBe('CONFLICT')
	})

	it('ensureFreshCatalog isolates inflight refreshes per db instance', async () => {
		// Create a second independent Db wrapper with its own mock/in-memory catalog state by
		// wrapping a distinct Db object whose catalogFetchedAt returns null and batch records writes.
		const now = new Date()
		const sampleCatalog = (id: string) => ({
			models: [
				{
					id,
					label: id,
					price: { input: 0.001, cachedInput: 0.0005, output: 0.002 },
					contextWindow: 128_000,
					functionCalling: true,
					maxOutputTokens: 4096,
					supportsVision: false,
					supportsStructuredOutput: true,
					supportsReasoning: false,
					cacheWrite: null,
					efforts: [],
					effortMandatory: false,
					requiresWorkersPaid: false,
					deprecationDate: null,
				},
			],
			tts: [],
			stt: [],
		})

		// First ensure db is clean for our test model IDs, or use a second Db wrapper backed by env.DB
		// vs a separate fake Db to verify db2 is not skipped when db1 has an inflight refresh.
		let db2BatchCalled = false
		const fakeDb2 = {
			select: () => ({
				from: () => Promise.resolve([{ at: null }]),
			}),
			insert: () => ({
				values: () => ({
					onConflictDoUpdate: () => ({}),
				}),
			}),
			delete: () => ({
				where: () => ({}),
			}),
			batch: async () => {
				db2BatchCalled = true
				return []
			},
		} as unknown as ReturnType<typeof createDb>

		// Ensure env.DB is empty for model_catalog before starting slow refresh on db1
		const db1 = createDb(env.DB)
		const existing = await offeredModels(db1, 'chat', now)
		if (existing.length > 0) {
			// Force stale by passing a future `now` so db1 triggers a refresh
		}
		const futureNow = new Date(now.getTime() + 60 * 60 * 1000)

		let db1FetchStarted!: () => void
		const db1InFetch = new Promise<void>((resolve) => {
			db1FetchStarted = resolve
		})
		let releaseDb1!: () => void
		const db1Gate = new Promise<void>((resolve) => {
			releaseDb1 = resolve
		})

		const p1 = ensureFreshCatalog(
			db1,
			async () => {
				db1FetchStarted()
				await db1Gate
				return sampleCatalog('@cf/meta/llama-3.1-8b-instruct')
			},
			{ now: futureNow },
		)
		await db1InFetch
		const p2 = ensureFreshCatalog(
			fakeDb2,
			async () => sampleCatalog('@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
			{ now: futureNow },
		)

		await p2
		expect(db2BatchCalled).toBe(true)
		releaseDb1()
		await p1
	})

	it('deleteWebhookEndpointOp and setWebhookEndpointEnabledOp avoid TOCTOU races', async () => {
		const owner = await signUp('audit-wh@example.com')
		const { organizationId: orgId } = await requireMember({ auth, headers: owner.headers })
		const agentId = `agent-${crypto.randomUUID()}`
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name: 'Webhook Agent',
			templateId: 'assistant',
		})

		const kek = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
		const principal = principalFor(owner.user, { activeOrganizationId: orgId })

		await invoke(
			createOrRotateWebhookEndpointOp,
			{ db, webhookKek: kek },
			principal,
			{ agentId },
			orgId,
		)

		// Concurrent deletes: only one may report deleted: true.
		const [d1, d2] = await Promise.all([
			invoke(deleteWebhookEndpointOp, { db }, principal, { agentId }, orgId),
			invoke(deleteWebhookEndpointOp, { db }, principal, { agentId }, orgId),
		])
		expect([d1.deleted, d2.deleted].filter(Boolean)).toHaveLength(1)

		// Enabling a deleted/missing endpoint must throw NOT_FOUND.
		await expect(
			invoke(
				setWebhookEndpointEnabledOp,
				{ db },
				principal,
				{ agentId, enabled: false },
				orgId,
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
	})

	it('revokeConnectedAppOp revokes tokens and deletes consent atomically in a single batch', async () => {
		const owner = await signUp('audit-oauth@example.com')
		const { organizationId: orgId } = await requireMember({ auth, headers: owner.headers })
		const clientId = `client-${crypto.randomUUID()}`
		const consentId = `consent-${crypto.randomUUID()}`
		const refreshId = `rt-${crypto.randomUUID()}`
		const accessId = `at-${crypto.randomUUID()}`
		const now = new Date()

		await db.insert(oauthClient).values({
			id: `oc-${crypto.randomUUID()}`,
			clientId,
			name: 'Audit App',
			redirectUris: JSON.stringify(['https://app.example.com/cb']),
			createdAt: now,
			updatedAt: now,
		})
		await db.insert(oauthConsent).values({
			id: consentId,
			clientId,
			userId: owner.user.id,
			referenceId: orgId,
			scopes: 'hare:read',
			createdAt: now,
			updatedAt: now,
		})
		await db.insert(oauthRefreshToken).values({
			id: refreshId,
			token: `tok-${refreshId}`,
			clientId,
			userId: owner.user.id,
			referenceId: orgId,
			scopes: 'hare:read',
			expiresAt: new Date(now.getTime() + 60_000),
			createdAt: now,
		})
		await db.insert(oauthAccessToken).values({
			id: accessId,
			token: `tok-${accessId}`,
			clientId,
			userId: owner.user.id,
			referenceId: orgId,
			scopes: 'hare:read',
			expiresAt: new Date(now.getTime() + 60_000),
			createdAt: now,
		})

		let batchCalls = 0
		const trackedDb = new Proxy(db, {
			get(target, prop, receiver) {
				if (prop === 'batch') {
					return (...args: unknown[]) => {
						batchCalls++
						return (target.batch as (...a: unknown[]) => unknown)(...args)
					}
				}
				return Reflect.get(target, prop, receiver)
			},
		})

		const res = await invoke(
			revokeConnectedAppOp,
			{ db: trackedDb },
			principalFor(owner.user),
			{ consentId },
		)
		expect(res).toEqual({ revoked: true, consentId })
		expect(batchCalls).toBe(1)

		const [rt] = await db
			.select({ revoked: oauthRefreshToken.revoked })
			.from(oauthRefreshToken)
			.where(eq(oauthRefreshToken.id, refreshId))
		expect(rt?.revoked).toBeInstanceOf(Date)

		const atRows = await db
			.select({ id: oauthAccessToken.id })
			.from(oauthAccessToken)
			.where(eq(oauthAccessToken.id, accessId))
		expect(atRows).toHaveLength(0)

		const consentRows = await db
			.select({ id: oauthConsent.id })
			.from(oauthConsent)
			.where(eq(oauthConsent.id, consentId))
		expect(consentRows).toHaveLength(0)
	})
})
