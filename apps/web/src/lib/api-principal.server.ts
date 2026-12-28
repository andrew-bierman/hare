// Resolves the @hare/core Principal for `/api/v1` requests from either an OAuth bearer or a Better Auth cookie.
import { OperationError, type Principal } from '@hare/core'
import type { Db } from '@hare/data'
import { APIError } from 'better-auth/api'
import { requireBearer } from './api-v1.server'
import type { Auth } from './auth'

const SAFE_METHODS = new Set(['GET', 'HEAD'])

function originOf(url: string | undefined | null) {
	if (!url) return null
	try {
		return new URL(url).origin
	} catch {
		return null
	}
}

async function isPlatformAdmin(auth: Auth, userId: string) {
	const allowed = await auth.api.userHasPermission({
		body: { userId, permissions: { user: ['ban'] } },
	})
	return allowed.success
}

export async function resolveApiPrincipal(options: {
	auth: Auth
	db: Db
	request: Request
}): Promise<Principal | null> {
	const { auth, db, request } = options
	const authHeader = request.headers.get('authorization')

	if (authHeader && /^Bearer\s+/i.test(authHeader)) {
		try {
			const caller = await requireBearer({ auth, db, request })
			return {
				user: {
					id: caller.id,
					name: caller.name,
					email: caller.email,
					image: caller.image ?? null,
				},
				isPlatformAdmin: () => isPlatformAdmin(auth, caller.id),
			}
		} catch (error) {
			if (error instanceof APIError) {
				const message = error.body?.message ?? 'The access token is invalid or expired.'
				throw new OperationError('UNAUTHORIZED', message)
			}
			throw error
		}
	}

	const session = await auth.api.getSession({ headers: request.headers })
	if (!session) return null

	if (!SAFE_METHODS.has(request.method.toUpperCase())) {
		const authContext = await auth.$context
		const expected = originOf(
			typeof authContext.options.baseURL === 'string'
				? authContext.options.baseURL
				: authContext.baseURL,
		)
		const actual = originOf(request.headers.get('origin'))
		if (!expected || actual !== expected) {
			throw new OperationError('FORBIDDEN', 'Invalid origin.')
		}
	}

	return {
		user: {
			id: session.user.id,
			name: session.user.name,
			email: session.user.email,
			image: session.user.image ?? null,
		},
		activeOrganizationId: session.session.activeOrganizationId ?? null,
		isPlatformAdmin: () => isPlatformAdmin(auth, session.user.id),
	}
}
