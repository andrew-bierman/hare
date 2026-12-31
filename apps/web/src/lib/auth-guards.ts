// Server-side access checks. The guards take request headers so tests can call them directly.

import { env, waitUntil } from 'cloudflare:workers'
import {
	classifyRateLimitBucket,
	enforceRateLimit,
	isRateLimitActive,
	isRateLimitEnabled,
	type RateLimitEnv,
} from '@hare/kit'
import { APIError } from 'better-auth/api'
import { type Auth, createAuth } from './auth'

let cached: Auth | undefined
let contextSettled = false
/**
 * The Better Auth instance for this Worker (env is fixed per isolate).
 *
 * `createAuth` starts an async init whose promise (`$context`) is created inside whichever
 * request first calls this. On Workers, a promise created by a request that ended before it
 * settled can never settle, so awaiting it in a later request throws "This promise was
 * created by a request that has since ended" — every auth call in the isolate then 500s.
 * Only reuse an instance whose init has settled; an unsettled one (aborted first request,
 * or a concurrent request still in flight) is replaced, which is safe because init is
 * idempotent (the oauth-provider resource seed and native-client insert are both guarded).
 */
export function getAuth(factory: () => Auth = () => createAuth(env, { waitUntil })) {
	if (cached && contextSettled) return cached
	const auth = factory()
	cached = auth
	contextSettled = false
	auth.$context.then(
		() => {
			if (cached === auth) contextSettled = true
		},
		() => {
			if (cached === auth) {
				cached = undefined
				contextSettled = false
			}
		},
	)
	return auth
}

/** Enforces IP and (when signed in) per-user rate limits on `/api/auth/*` and `/api/auth/oauth2/*`. */
export async function enforceAuthRateLimit(options: {
	request: Request
	auth?: Auth
	rateLimitEnv?: RateLimitEnv
}): Promise<Response | null> {
	const rlEnv = options.rateLimitEnv ?? env
	if (!isRateLimitEnabled(rlEnv)) return null
	const bucket = classifyRateLimitBucket(options.request)
	if (!bucket || !isRateLimitActive({ env: rlEnv, bucket })) return null

	const ipLimited = await enforceRateLimit({ request: options.request, env: rlEnv, bucket })
	if (ipLimited) return ipLimited

	if (options.request.headers.get('cookie')) {
		const auth = options.auth ?? getAuth()
		const session = await auth.api
			.getSession({ headers: options.request.headers })
			.catch(() => null)
		if (session?.user?.id) {
			return enforceRateLimit({
				request: options.request,
				env: rlEnv,
				bucket,
				userId: session.user.id,
			})
		}
	}

	return null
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
