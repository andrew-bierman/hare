import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { createFileRoute } from '@tanstack/react-router'
import { handleApiV1 } from '@/lib/api-v1.server'
import { getAuth } from '@/lib/auth-guards'

// The native clients' JSON API (S0): bearer-authenticated, see api-v1.server.ts.
const handle = ({ request }: { request: Request }) =>
	handleApiV1({ auth: getAuth(), db: createDb(env.DB), request })

export const Route = createFileRoute('/api/v1/$')({
	server: { handlers: { GET: handle, POST: handle } },
})
