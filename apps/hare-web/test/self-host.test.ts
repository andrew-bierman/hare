import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { user as userTable } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { canSignInWithGithub, createAuth } from '../src/lib/auth'
import { requireMember } from '../src/lib/auth-guards'
import { signConnectToken } from '../src/lib/connect-token'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

describe('self-host mode', () => {
	it('promotes the first user to admin when HARE_ADMIN_USER_IDS is empty, not the second', async () => {
		const selfAuth = createAuth({
			...env,
			HARE_MODE: 'self',
			HARE_ADMIN_USER_IDS: '',
			GITHUB_CLIENT_ID: undefined,
			GITHUB_CLIENT_SECRET: undefined,
		})

		const first = await selfAuth.api.signUpEmail({
			body: { name: 'First', email: 'first-self@example.com', password: 'password1234' },
		})
		const [firstRow] = await db
			.select({ role: userTable.role })
			.from(userTable)
			.where(eq(userTable.id, first.user.id))
		expect(firstRow?.role).toBe('admin')

		const second = await selfAuth.api.signUpEmail({
			body: { name: 'Second', email: 'second-self@example.com', password: 'password1234' },
		})
		const [secondRow] = await db
			.select({ role: userTable.role })
			.from(userTable)
			.where(eq(userTable.id, second.user.id))
		expect(secondRow?.role).not.toBe('admin')
	})

	it('skips the GitHub allowlist in self mode', async () => {
		expect(
			await canSignInWithGithub({
				env: { ...env, HARE_MODE: 'self', HARE_ALLOWED_GITHUB_IDS: '', HARE_LAUNCHED: 'false' },
				githubId: 999999999,
			}),
		).toBe(true)
	})

	it('skips the balance gate on signConnectToken in self mode but enforces it in hosted mode', async () => {
		const selfAuth = createAuth({ ...env, HARE_MODE: 'self' })
		const res = await selfAuth.api.signUpEmail({
			body: { name: 'Token User', email: 'token-self@example.com', password: 'password1234' },
			returnHeaders: true,
		})
		const headers = new Headers()
		for (const cookie of res.headers.getSetCookie()) {
			headers.append('cookie', cookie.split(';')[0] ?? '')
		}
		const { organizationId } = await requireMember({ auth: selfAuth, headers })
		const agentId = `agent-${crypto.randomUUID()}`
		await db
			.insert(agents)
			.values({ id: agentId, organizationId, name: 'Self Agent', templateId: 'assistant' })

		// Org starts with balanceMicroUsd = 0.
		await expect(
			signConnectToken({
				auth: selfAuth,
				db,
				userId: res.response.user.id,
				organizationId,
				agentId,
				mode: 'hosted',
			}),
		).rejects.toMatchObject({ statusCode: 402 })

		const issued = await signConnectToken({
			auth: selfAuth,
			db,
			userId: res.response.user.id,
			organizationId,
			agentId,
			mode: 'self',
		})
		expect(typeof issued.token).toBe('string')
	})
})
