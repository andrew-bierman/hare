import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/api/version')({
	server: {
		handlers: {
			GET: () =>
				Response.json({ build: __HARE_BUILD__ }, { headers: { 'Cache-Control': 'no-store' } }),
		},
	},
})
