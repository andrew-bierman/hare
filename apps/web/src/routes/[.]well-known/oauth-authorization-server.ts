import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import { createFileRoute } from '@tanstack/react-router'
import { getAuth } from '@/lib/auth-guards'

const handle = async ({ request }: { request: Request }) => {
	const auth = getAuth()
	const res = await oauthProviderAuthServerMetadata(auth)(request)
	const body = (await res.json()) as Record<string, unknown>
	// Advertise public client registration & PKCE S256 clearly for MCP clients (RFC 8414).
	return Response.json(
		{
			...body,
			code_challenge_methods_supported: ['S256'],
		},
		{
			status: res.status,
			headers: {
				'cache-control': 'public, max-age=300',
			},
		},
	)
}

export const Route = createFileRoute('/.well-known/oauth-authorization-server')({
	server: { handlers: { GET: handle } },
})
