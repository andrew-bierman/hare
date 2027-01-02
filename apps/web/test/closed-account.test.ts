// Once a deletion is recorded the account is closed: no signing in, no API token, no invite.
import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb, recordAccountDeletion } from '@hare/data'
import { member, organization, session } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { ACCOUNT_CLOSING_MESSAGE } from '@hare/kit/browser'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { handleAuthRequest } from '../src/lib/auth'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = env.BETTER_AUTH_URL

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

const createSession = async (userId: string) =>
	(await auth.$context).internalAdapter.createSession(userId)

describe('an account whose deletion is recorded', () => {
	it('is signed out, and cannot sign in again', async () => {
		const closing = await signUp('closing@example.com')
		const other = await signUp('bystander@example.com')
		await recordAccountDeletion(db, closing.user.id)

		expect(await db.select().from(session).where(eq(session.userId, closing.user.id))).toEqual([])
		await expect(createSession(closing.user.id)).rejects.toMatchObject({
			body: { message: ACCOUNT_CLOSING_MESSAGE },
		})
		await expect(createSession(other.user.id)).resolves.toMatchObject({ userId: other.user.id })

		const me = await exports.default.fetch(`${BASE}/api/v1/me/linked-accounts`, {
			headers: closing.headers,
		})
		expect(me.status).toBe(401)
	})

	it('cannot restore an archived agent', async () => {
		const closing = await signUp('restore@example.com')
		const [orgId, agentId] = [`org-${closing.user.id}`, `agent-${closing.user.id}`]
		const createdAt = new Date()
		await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt })
		await db.insert(member).values({
			id: `member-${closing.user.id}`,
			organizationId: orgId,
			userId: closing.user.id,
			role: 'owner',
			createdAt,
		})
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name: 'Scout',
			templateId: 'assistant',
			createdBy: closing.user.id,
		})
		const setArchived = async (archived: boolean) => {
			const response = await exports.default.fetch(
				`${BASE}/api/v1/orgs/${orgId}/agents/${agentId}/archived`,
				{
					method: 'PUT',
					headers: {
						cookie: closing.headers.get('cookie') ?? '',
						origin: `${BASE}`,
						'content-type': 'application/json',
					},
					body: JSON.stringify({ archived }),
				},
			)
			return response.status
		}
		const archivedAt = async () =>
			(await db.select().from(agents).where(eq(agents.id, agentId)))[0]?.archivedAt
		expect(await setArchived(true)).toBe(200)

		await recordAccountDeletion(db, closing.user.id)

		expect(await setArchived(false)).toBe(401)
		expect(await archivedAt()).toBeInstanceOf(Date)
	})

	it('lands a refused sign-in link on the sign-in page', async () => {
		const closing = await signUp('link@example.com')
		await recordAccountDeletion(db, closing.user.id)

		const response = await handleAuthRequest({
			invitationId: undefined,
			navigation: new Request(`${BASE}/api/auth/magic-link/verify`),
			handler: async () => {
				await createSession(closing.user.id).catch(() => {})
				return new Response('refused', { status: 403 })
			},
		})
		expect(response.headers.get('location')).toBe(`${BASE}/sign-in?error=account_closing`)
	})
})
