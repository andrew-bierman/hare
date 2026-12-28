import { createFileRoute } from '@tanstack/react-router'
import { handleMcpRequest } from '@/lib/mcp.server'

const handle = ({ request }: { request: Request }) => handleMcpRequest(request)

export const Route = createFileRoute('/mcp')({
	server: { handlers: { GET: handle, POST: handle, DELETE: handle } },
})
