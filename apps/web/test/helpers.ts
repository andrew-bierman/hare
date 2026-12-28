import { env } from 'cloudflare:workers'
import { makeSignature } from 'better-auth/crypto'
import { createAuth } from '../src/lib/auth'

export const auth = createAuth(env)

/** Creates a user through Better Auth (so the user hooks run), plus a signed session cookie. */
export async function signUp(email: string, extra: Record<string, unknown> = {}) {
	const ctx = await auth.$context
	const user = await ctx.internalAdapter.createUser(
		{
			email,
			name: email,
			emailVerified: true,
			...extra,
		},
		{ method: 'email-password' },
	)
	const session = await ctx.internalAdapter.createSession(user.id)
	const headers = new Headers({
		cookie: `${ctx.authCookies.sessionToken.name}=${session.token}.${await makeSignature(session.token, ctx.secret)}`,
	})
	return { user, session, headers }
}
