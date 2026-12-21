// Per-isolate Elysia `/api/v1` app shared by the HTTP route and in-process SSR loaders.
import { env, waitUntil } from 'cloudflare:workers'
import { createApi } from '@hare/core'
import { createDb } from '@hare/data'
import { parseHareMode } from '@hare/kit'
import { resolveApiPrincipal } from './api-principal.server'
import { handleApiV1 } from './api-v1.server'
import { getAuth } from './auth-guards'

let cachedApi: { fetch: (request: Request) => Promise<Response> | Response } | undefined

export function getApi() {
	if (!cachedApi) {
		const auth = getAuth()
		const db = createDb(env.DB)
		const mode = parseHareMode(env.HARE_MODE)
		cachedApi = createApi({
			db,
			ai: env.AI,
			background: waitUntil,
			mode,
			principal: (request) => resolveApiPrincipal({ auth, db, request }),
		}).all('/*', ({ request, body }) => {
			// Elysia's dynamic handler (aot: false) ignores `parse: 'none'` and consumes JSON bodies.
			const forwarded =
				request.bodyUsed && body !== undefined
					? new Request(request.url, {
							method: request.method,
							headers: request.headers,
							body: JSON.stringify(body),
						})
					: request
			return handleApiV1({ auth, db, request: forwarded, mode })
		})
	}
	return cachedApi
}
