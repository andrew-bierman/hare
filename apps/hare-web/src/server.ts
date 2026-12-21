// hare-web's Worker entry: TanStack Start, plus `/agents/*` passed through to hare-agents.
// The browser reaches agents on hare-web's own origin in dev (auxiliary Worker) and prod alike;
// hare-agents checks the connect token, so this hop adds no trust.
import { env } from 'cloudflare:workers'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'

export default createServerEntry({
	fetch(request) {
		if (new URL(request.url).pathname.startsWith('/agents/')) return env.HARE_AGENTS.fetch(request)
		return handler.fetch(request)
	},
})
