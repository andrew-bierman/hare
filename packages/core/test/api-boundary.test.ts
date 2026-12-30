// What crosses the API boundary: org-restricted tokens stay in their org, and errors never echo input.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import {
	invitation,
	member,
	oauthClient,
	oauthConsent,
	organization,
	user,
} from '@hare/data/auth-schema'
import { agents, contentReports } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
	acceptInviteOp,
	createApi,
	getMeOp,
	invoke,
	listConnectedAppsOp,
	type Principal,
	reportMessageOp,
} from '../src'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))
afterEach(() => vi.restoreAllMocks())

/** A user in orgs A and B, each with an agent and a consent, holding a token restricted to A. */
async function seed() {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u-${id}`
	const [a, b, other] = [`a-${id}`, `b-${id}`, `other-${id}`]
	const now = new Date()
	await db
		.insert(user)
		.values({ id: userId, name: 'U', email: `${id}@example.test`, emailVerified: true })
	await db
		.insert(organization)
		.values([a, b, other].map((org) => ({ id: org, name: org, slug: org, createdAt: now })))
	await db.insert(oauthClient).values({
		id: `client-${id}`,
		clientId: `client-${id}`,
		redirectUris: [],
		createdAt: now,
		updatedAt: now,
	})
	for (const org of [a, b]) {
		await db
			.insert(member)
			.values({ id: `m-${org}`, organizationId: org, userId, role: 'owner', createdAt: now })
		await db.insert(agents).values({
			id: `agent-${org}`,
			organizationId: org,
			name: 'Agent',
			templateId: 'assistant',
		})
		await db.insert(oauthConsent).values({
			id: `consent-${org}`,
			clientId: `client-${id}`,
			userId,
			referenceId: org,
			scopes: [],
			createdAt: now,
			updatedAt: now,
		})
	}
	const principal: Principal = {
		user: { id: userId, name: 'U', email: `${id}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
	return { a, b, other, userId, principal, scoped: { ...principal, scopedOrganizationId: a } }
}

describe('a token restricted to one organization', () => {
	it('sees only that organization and its connected apps', async () => {
		const f = await seed()
		const me = await invoke(getMeOp, { db }, f.scoped, undefined)
		expect(me.orgs.map((o) => o.id)).toEqual([f.a])
		const { apps } = await invoke(listConnectedAppsOp, { db }, f.scoped, undefined)
		expect(apps.map((app) => app.organizationId)).toEqual([f.a])

		const all = await invoke(getMeOp, { db }, f.principal, undefined)
		expect(all.orgs.map((o) => o.id).sort()).toEqual([f.a, f.b].sort())
	})

	it('cannot report into, or join, another organization', async () => {
		const f = await seed()
		const report = (org: string) =>
			invoke(reportMessageOp, { db }, f.scoped, {
				messageId: 'msg',
				conversationId: `agent-${org}`,
				reason: 'spam',
			})
		await expect(report(f.b)).rejects.toMatchObject({ status: 'FORBIDDEN' })
		await expect(report(f.a)).resolves.toMatchObject({ status: 'open' })
		const reports = await db
			.select()
			.from(contentReports)
			.where(eq(contentReports.reporterId, f.userId))
		expect(reports.map((r) => r.organizationId)).toEqual([f.a])

		const invitationId = crypto.randomUUID()
		await db.insert(invitation).values({
			id: invitationId,
			organizationId: f.other,
			email: 'invite-x@invite.hare.invalid',
			role: 'member',
			status: 'pending',
			expiresAt: new Date(Date.now() + 60_000),
			inviterId: f.userId,
		})
		await expect(invoke(acceptInviteOp, { db }, f.scoped, { invitationId })).rejects.toMatchObject({
			status: 'FORBIDDEN',
		})
		const [row] = await db.select().from(invitation).where(eq(invitation.id, invitationId))
		expect(row?.status).toBe('pending')
	})
})

describe('validation errors', () => {
	it('name the field that is wrong without echoing the submitted secret', async () => {
		const f = await seed()
		const api = createApi({ db, principal: async () => f.principal })
		const res = await api.handle(
			new Request(`${BASE}/api/v1/orgs/${f.a}/agents/agent-${f.a}/mcp-servers/github/secret`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ headerName: 'not a header', secret: 'Bearer s3cret-value' }),
			}),
		)
		expect(res.status).toBe(400)
		const text = await res.text()
		expect(text).toContain('headerName: Invalid HTTP header name.')
		expect(text).not.toContain('s3cret-value')
	})

	it('hide a response that does not match its schema behind a 500', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const api = createApi({
			db,
			principal: async () => null,
			signInConfig: { mode: 'internal-value' } as never,
		})
		const res = await api.handle(new Request(`${BASE}/api/v1/sign-in-config`))
		expect(res.status).toBe(500)
		expect(await res.json()).toEqual({
			error: 'INTERNAL_SERVER_ERROR',
			message: 'Something went wrong.',
		})
		expect(JSON.stringify(logged.mock.calls)).not.toContain('internal-value')
	})

	it('answer a transient database failure with a retryable 503, and log the query without its values', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const f = await seed()
		const failed = new Error(
			'Failed query: select "id" from "session" where "token" = ?\nparams: s3cret-session-token',
			{ cause: new Error('D1_ERROR: Network connection lost.') },
		)
		const api = createApi({
			db,
			principal: async () => {
				throw failed
			},
		})
		const res = await api.handle(
			new Request(`${BASE}/api/v1/orgs/${f.a}/agents/agent-${f.a}/export`),
		)
		expect(res.status).toBe(503)
		expect(res.headers.get('retry-after')).toBe('1')
		expect(await res.json()).toEqual({
			error: 'SERVICE_UNAVAILABLE',
			message: 'Hare is briefly unavailable. Try again in a moment.',
		})
		const lines = JSON.stringify(logged.mock.calls)
		expect(lines).toContain('Network connection lost')
		expect(lines).toContain('Failed query: select')
		expect(lines).not.toContain('s3cret-session-token')
	})

	it('keep any other failure a 500, with its cause in the log', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const f = await seed()
		const api = createApi({
			db,
			principal: async () => {
				throw new Error('outer', { cause: new Error('the real reason') })
			},
		})
		const res = await api.handle(
			new Request(`${BASE}/api/v1/agents/agent-${f.a}/connect-token`, { method: 'POST' }),
		)
		expect(res.status).toBe(500)
		expect(JSON.stringify(logged.mock.calls)).toContain('the real reason')
	})
})
