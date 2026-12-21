// Server-side access checks. The guards take request headers so tests can call them directly; the
// TanStack Start middlewares below wrap them for server functions.

import { env } from 'cloudflare:workers'
import { createMiddleware } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { APIError } from 'better-auth/api'
import { type Auth, createAuth } from './auth'

let cached: Auth | undefined
/** The Better Auth instance for this Worker (env is fixed per isolate). */
export function getAuth() {
	cached ??= createAuth(env)
	return cached
}

export type OrgRole = 'owner' | 'admin' | 'member'

/** The signed-in session, or 401. */
export async function requireSession(options: { auth: Auth; headers: Headers }) {
	const session = await options.auth.api.getSession({ headers: options.headers })
	if (!session) throw new APIError('UNAUTHORIZED', { message: 'Sign in first.' })
	return session
}

/**
 * The session plus the caller's membership in the active org, or 403. `roles` narrows who passes
 * (owner and admin edit agents; every member chats).
 */
export async function requireMember(options: { auth: Auth; headers: Headers; roles?: OrgRole[] }) {
	const session = await requireSession(options)
	const organizationId = session.session.activeOrganizationId
	if (!organizationId) throw new APIError('FORBIDDEN', { message: 'No active organization.' })
	const member = await options.auth.api
		.getActiveMember({ headers: options.headers })
		.catch(() => null)
	if (!member || member.organizationId !== organizationId)
		throw new APIError('FORBIDDEN', { message: 'Not a member of this organization.' })
	if (options.roles && !options.roles.includes(member.role as OrgRole))
		throw new APIError('FORBIDDEN', { message: 'Your role cannot do this.' })
	return { ...session, member, organizationId }
}

/** The session of a platform admin (Better Auth admin role), or 403. */
export async function requirePlatformAdmin(options: { auth: Auth; headers: Headers }) {
	const session = await requireSession(options)
	const allowed = await options.auth.api.userHasPermission({
		body: { userId: session.user.id, permissions: { user: ['ban'] } },
	})
	if (!allowed.success) throw new APIError('FORBIDDEN', { message: 'Platform admins only.' })
	return session
}

const headers = () => new Headers(getRequestHeaders())

export const authMiddleware = createMiddleware({ type: 'function' }).server(async ({ next }) =>
	next({ context: await requireSession({ auth: getAuth(), headers: headers() }) }),
)

export const memberMiddleware = createMiddleware({ type: 'function' }).server(async ({ next }) =>
	next({ context: await requireMember({ auth: getAuth(), headers: headers() }) }),
)

export const orgAdminMiddleware = createMiddleware({ type: 'function' }).server(async ({ next }) =>
	next({
		context: await requireMember({
			auth: getAuth(),
			headers: headers(),
			roles: ['owner', 'admin'],
		}),
	}),
)

export const platformAdminMiddleware = createMiddleware({ type: 'function' }).server(
	async ({ next }) =>
		next({ context: await requirePlatformAdmin({ auth: getAuth(), headers: headers() }) }),
)
