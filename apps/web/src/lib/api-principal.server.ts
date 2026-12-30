// Resolves the @hare/core Principal for `/api/v1` requests from either an OAuth bearer or a Better Auth cookie.
import { OperationError, type Principal } from '@hare/core'
import { type Db, retryTransient } from '@hare/data'
import { APIError } from 'better-auth/api'
import { requireBearer } from './api-v1.server'
import type { Auth } from './auth'

const SAFE_METHODS = new Set(['GET', 'HEAD'])
const BEARER_HEADER_RE = /^Bearer\s+/i
const expectedOriginByAuth = new WeakMap<Auth, Promise<string | null>>()

function originOf(url: string | undefined | null) {
	if (!url) return null
	try {
		return new URL(url).origin
	} catch {
		return null
	}
}

function getExpectedOrigin(auth: Auth): Promise<string | null> {
	const cached = expectedOriginByAuth.get(auth)
	if (cached) return cached
	const pending = Promise.resolve(auth.$context)
		.then((authContext) =>
			originOf(
				typeof authContext.options.baseURL === 'string'
					? authContext.options.baseURL
					: authContext.baseURL,
			),
		)
		.catch((error: unknown) => {
			expectedOriginByAuth.delete(auth)
			throw error
		})
	expectedOriginByAuth.set(auth, pending)
	return pending
}

function memoizedIsPlatformAdmin(auth: Auth, userId: string): () => Promise<boolean> {
	let pending: Promise<boolean> | undefined
	return () => {
		if (!pending) {
			pending = auth.api
				.userHasPermission({
					body: { userId, permissions: { user: ['ban'] } },
				})
				.then((allowed) => allowed.success)
				.catch((error: unknown) => {
					pending = undefined
					throw error
				})
		}
		return pending
	}
}

export async function resolveApiPrincipal(options: {
	auth: Auth
	db: Db
	request: Request
}): Promise<Principal | null> {
	const { auth, db, request } = options
	const authHeader = request.headers.get('authorization')

	if (authHeader && BEARER_HEADER_RE.test(authHeader)) {
		try {
			const caller = await requireBearer({ auth, db, request })
			return {
				user: {
					id: caller.id,
					name: caller.name,
					email: caller.email,
					image: caller.image ?? null,
				},
				isPlatformAdmin: memoizedIsPlatformAdmin(auth, caller.id),
			}
		} catch (error) {
			if (error instanceof APIError) {
				const message = error.body?.message ?? 'The access token is invalid or expired.'
				throw new OperationError('UNAUTHORIZED', message)
			}
			throw error
		}
	}

	// Reading a session repeats safely: at most it moves the same expiry forward again.
	const session = await retryTransient(() => auth.api.getSession({ headers: request.headers }))
	if (!session) return null

	if (!SAFE_METHODS.has(request.method.toUpperCase())) {
		const actual = originOf(request.headers.get('origin'))
		const expected = actual ? await getExpectedOrigin(auth) : null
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
		isPlatformAdmin: memoizedIsPlatformAdmin(auth, session.user.id),
	}
}
