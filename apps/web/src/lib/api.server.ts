// Per-isolate Elysia `/api/v1` app shared by the HTTP route and in-process SSR loaders.
import { env } from 'cloudflare:workers'
import { createApi, OperationError } from '@hare/core'
import { createDb } from '@hare/data'
import { enforceRateLimit, parseHareMode, RATE_LIMIT_MESSAGE } from '@hare/kit'
import { resolveApiPrincipal } from './api-principal.server'
import { handleApiV1 } from './api-v1.server'
import { getAuth } from './auth-guards'
import { buildOperationDeps } from './operation-deps.server'

let cachedApi: { fetch: (request: Request) => Promise<Response> | Response } | undefined

export function getApi() {
	if (!cachedApi) {
		const db = createDb(env.DB)
		const mode = parseHareMode(env.HARE_MODE)
		cachedApi = createApi({
			...buildOperationDeps(),
			principal: async (request) => {
				const principal = await resolveApiPrincipal({ auth: getAuth(), db, request })
				if (principal) {
					const limited = await enforceRateLimit({ request, env, userId: principal.user.id })
					if (limited) {
						const retryAfter = limited.headers.get('retry-after')
						throw new OperationError(
							'TOO_MANY_REQUESTS',
							RATE_LIMIT_MESSAGE,
							retryAfter ? { 'retry-after': retryAfter } : undefined,
						)
					}
				}
				return principal
			},
		})
			.onBeforeHandle(
				async ({ request }) => (await enforceRateLimit({ request, env })) ?? undefined,
			)
			.all('/*', ({ request, body }) => {
				// Elysia's dynamic handler (aot: false) ignores `parse: 'none'` and consumes JSON bodies.
				const forwarded =
					request.bodyUsed && body !== undefined
						? new Request(request.url, {
								method: request.method,
								headers: request.headers,
								body: JSON.stringify(body),
							})
						: request
				return handleApiV1({ auth: getAuth(), db, request: forwarded, mode, rateLimitEnv: env })
			})
	}
	return cachedApi
}
