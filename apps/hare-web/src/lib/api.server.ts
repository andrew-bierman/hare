// Per-isolate Elysia `/api/v1` app shared by the HTTP route and in-process SSR loaders.
import { env, waitUntil } from 'cloudflare:workers'
import { createApi, OperationError, type OperationErrorStatus } from '@hare/core'
import { createDb } from '@hare/data'
import { enforceRateLimit, isSelfHosted, parseHareMode, RATE_LIMIT_MESSAGE } from '@hare/kit'
import { APIError } from 'better-auth/api'
import { resolveApiPrincipal } from './api-principal.server'
import { handleApiV1 } from './api-v1.server'
import { isLaunched } from './auth'
import { getAuth } from './auth-guards'
import { signConnectToken } from './connect-token'
import { runAgentViaBinding } from './run-agent.server'

const STATUS_MAP: Partial<Record<number, OperationErrorStatus>> = {
	400: 'BAD_REQUEST',
	401: 'UNAUTHORIZED',
	402: 'PAYMENT_REQUIRED',
	403: 'FORBIDDEN',
	404: 'NOT_FOUND',
	409: 'CONFLICT',
}

let cachedApi: { fetch: (request: Request) => Promise<Response> | Response } | undefined

export function getApi() {
	if (!cachedApi) {
		const db = createDb(env.DB)
		const mode = parseHareMode(env.HARE_MODE)
		const hareHosts = [env.BETTER_AUTH_URL, env.HARE_AGENTS_ORIGIN].filter((v): v is string =>
			Boolean(v?.trim()),
		)
		cachedApi = createApi({
			db,
			ai: env.AI,
			background: waitUntil,
			hareHosts,
			mode,
			launched: isLaunched(env),
			webhookKek: env.WEBHOOK_KEK,
			byokKek: env.BYOK_KEK,
			webhookBaseUrl: env.BETTER_AUTH_URL,
			signInConfig: {
				mode,
				githubConfigured: Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()),
				emailPasswordEnabled: isSelfHosted(env.HARE_MODE),
			},
			vapidPublicKey: env.VAPID_PUBLIC_KEY?.trim() || undefined,
			runAgent: runAgentViaBinding,
			signConnectToken: async (options) => {
				try {
					return await signConnectToken({ auth: getAuth(), db, ...options })
				} catch (error) {
					if (error instanceof APIError) {
						const status = STATUS_MAP[error.statusCode] ?? 'BAD_REQUEST'
						throw new OperationError(status, error.body?.message ?? status)
					}
					throw error
				}
			},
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
