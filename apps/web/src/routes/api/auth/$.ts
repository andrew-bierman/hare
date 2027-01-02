import { createFileRoute } from '@tanstack/react-router'
import { getCookie } from '@tanstack/react-start/server'
import { handleAuthRequest, INVITE_COOKIE } from '@/lib/auth'
import { enforceAuthRateLimit, getAuth } from '@/lib/auth-guards'

const handle = async ({ request }: { request: Request }) => {
	const limited = await enforceAuthRateLimit({ request })
	if (limited) return limited
	return handleAuthRequest({
		invitationId: getCookie(INVITE_COOKIE) || undefined,
		handler: () => getAuth().handler(request),
		navigation: request.method === 'GET' ? request : undefined,
	})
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
