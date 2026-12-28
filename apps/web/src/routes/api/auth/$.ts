import { createFileRoute } from '@tanstack/react-router'
import { getCookie } from '@tanstack/react-start/server'
import { INVITE_COOKIE, withInviteContext } from '@/lib/auth'
import { enforceAuthRateLimit, getAuth } from '@/lib/auth-guards'

const handle = async ({ request }: { request: Request }) => {
	const limited = await enforceAuthRateLimit({ request })
	if (limited) return limited
	return withInviteContext(getCookie(INVITE_COOKIE) || undefined, () => getAuth().handler(request))
}

// Better Auth: GitHub OAuth, sessions, organizations, admin, and the JWKS at /api/auth/jwks.
export const Route = createFileRoute('/api/auth/$')({
	server: {
		handlers: {
			GET: handle,
			POST: handle,
		},
	},
})
