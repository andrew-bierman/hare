// hare-web's Worker entry: TanStack Start, plus `/agents/*` passed through to hare-agents.
// The browser reaches agents on hare-web's own origin in dev (auxiliary Worker) and prod alike;
// hare-agents checks the connect token, so this hop adds no trust.
import { env } from 'cloudflare:workers'
import { finishAccountDeletions } from '@hare/core'
import { enforceRateLimit } from '@hare/kit'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { isStaleServerFnMessage, STALE_HEADER } from './lib/app-version'
import { buildOperationDeps } from './lib/operation-deps.server'
import { PERSONA_ASSET_PATH, servePersonaAsset } from './lib/persona-asset'
import { receiveTestMail } from './lib/test-inbox'

const SERVER_FN_PREFIX = '/_serverFn/'

const entry = createServerEntry({
	async fetch(request) {
		const { pathname } = new URL(request.url)
		if (pathname.startsWith('/agents/') || pathname.startsWith('/hooks/'))
			return env.HARE_AGENTS.fetch(request)
		if (pathname === PERSONA_ASSET_PATH) return servePersonaAsset(env.HARE_ASSETS)
		const rateLimited = await enforceRateLimit({ request, env })
		if (rateLimited) return rateLimited
		const response = await handler.fetch(request)
		// When a tab calls a server function ID from an older deploy, TanStack Start answers 500 with
		// a Seroval-serialized error. Keep the body and x-tss-serialized header so serverFnFetcher
		// still throws the Error client-side, while marking the response 410 + x-hare-stale: 1.
		if (response.status === 500 && pathname.startsWith(SERVER_FN_PREFIX)) {
			const body = await response.clone().text()
			if (isStaleServerFnMessage(body)) {
				const headers = new Headers(response.headers)
				headers.set(STALE_HEADER, '1')
				return new Response(body, { status: 410, statusText: 'Gone', headers })
			}
		}
		return response
	},
})

export default {
	...entry,
	// Email Routing delivers the test mailboxes here (src/lib/test-inbox.ts).
	email: (message: ForwardableEmailMessage) => receiveTestMail({ message, env }),
	// Hourly. Here and not in hare-agents: ending Apple access needs the Apple key, which only hare-web holds.
	scheduled: () => finishAccountDeletions(buildOperationDeps()),
}
