// An account is only deleted by `deleteAccount`, which cleans up what Better Auth's admin route would leave.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { user } from '@hare/data/auth-schema'
import { eq } from 'drizzle-orm'
import { beforeAll, expect, it } from 'vitest'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
// test/wrangler.jsonc's BETTER_AUTH_URL.
const BASE = 'https://hare.test'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

it.each(['/api/auth/admin/remove-user', '/api/auth/admin/remove-user/'])(
	'does not let an administrator remove a user through %s',
	async (path) => {
		const admin = await signUp(`admin-${crypto.randomUUID()}@example.com`, { role: 'admin' })
		const other = await signUp(`other-${crypto.randomUUID()}@example.com`)
		const headers = new Headers(admin.headers)
		headers.set('content-type', 'application/json')
		headers.set('origin', BASE)

		const response = await auth.handler(
			new Request(`${BASE}${path}`, {
				method: 'POST',
				headers,
				body: JSON.stringify({ userId: other.user.id }),
			}),
		)

		expect(response.status).toBe(404)
		expect(await db.select().from(user).where(eq(user.id, other.user.id))).toHaveLength(1)
	},
)
