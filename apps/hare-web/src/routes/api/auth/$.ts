import { createFileRoute } from '@tanstack/react-router'
import { getCookie } from '@tanstack/react-start/server'
import { INVITE_COOKIE, withInviteContext } from '@/lib/auth'
import { getAuth } from '@/lib/auth-guards'

// Better Auth: GitHub OAuth, sessions, organizations, admin, and the JWKS at /api/auth/jwks.
export const Route = createFileRoute('/api/auth/$')({
	server: {
		handlers: {
			GET: ({ request }) =>
				withInviteContext(getCookie(INVITE_COOKIE) || undefined, () => getAuth().handler(request)),
			POST: ({ request }) =>
				withInviteContext(getCookie(INVITE_COOKIE) || undefined, () => getAuth().handler(request)),
		},
	},
})
