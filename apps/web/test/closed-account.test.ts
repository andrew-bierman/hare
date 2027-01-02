// Once a deletion is recorded the account is closed: no signing in, no API token, no invite.
import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb, recordAccountDeletion } from '@hare/data'
import { session } from '@hare/data/auth-schema'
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
