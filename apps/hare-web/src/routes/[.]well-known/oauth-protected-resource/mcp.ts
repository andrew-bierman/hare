import { env } from 'cloudflare:workers'
import { createFileRoute } from '@tanstack/react-router'
import { buildProtectedResourceMetadata } from '@/lib/mcp.server'

const handle = ({ request }: { request: Request }) => {
	const baseURL = (env.BETTER_AUTH_URL ?? new URL(request.url).origin).replace(/\/+$/, '')
	return Response.json(buildProtectedResourceMetadata(baseURL), {
		headers: {
			'cache-control': 'public, max-age=300',
		},
	})
}

export const Route = createFileRoute('/.well-known/oauth-protected-resource/mcp')({
	server: { handlers: { GET: handle } },
})
