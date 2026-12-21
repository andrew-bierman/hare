import { createFileRoute } from '@tanstack/react-router'
import { getAuth } from '@/lib/auth-guards'

// Better Auth: GitHub OAuth, sessions, organizations, admin, and the JWKS at /api/auth/jwks.
export const Route = createFileRoute('/api/auth/$')({
	server: {
		handlers: {
			GET: ({ request }) => getAuth().handler(request),
			POST: ({ request }) => getAuth().handler(request),
		},
	},
})
