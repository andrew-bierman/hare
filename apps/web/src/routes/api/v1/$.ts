import { createFileRoute } from '@tanstack/react-router'
import { getApi } from '@/lib/api.server'

const handle = ({ request }: { request: Request }) => getApi().fetch(request)

export const Route = createFileRoute('/api/v1/$')({
	server: { handlers: { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle } },
})
