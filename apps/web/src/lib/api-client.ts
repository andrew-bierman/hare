// Isomorphic Eden treaty client for `/api/v1`: over HTTP in the browser, in-process during SSR.
import { treaty } from '@elysiajs/eden'
import type { Api } from '@hare/core'
import { createIsomorphicFn } from '@tanstack/react-start'

/** Disable Eden's implicit Date reviver so YYYY-MM-DD strings match the JSON/Zod contract. */
export const EDEN_TREATY_OPTIONS = { parseDate: false } as const

/** Returns a non-thenable wrapper around the Eden treaty client for `/api/v1`,
 * because awaiting a treaty Proxy directly triggers JS thenable assimilation on `.then`. */
export const apiClient = createIsomorphicFn()
	.client(async () => ({
		v1: treaty<Api>(window.location.origin, EDEN_TREATY_OPTIONS).api.v1,
	}))
	.server(async () => {
		const [{ getApi }, { getRequestHeaders }] = await Promise.all([
			import('./api.server'),
			import('@tanstack/react-start/server'),
		])
		const cookie = getRequestHeaders().get('cookie')
		return {
			v1: treaty<Api>(getApi() as unknown as Api, {
				...EDEN_TREATY_OPTIONS,
				headers: cookie ? { cookie } : undefined,
			}).api.v1,
		}
	})

/** Error thrown by `unwrap` when an Eden API call fails, preserving the HTTP status and code. */
export class ApiError extends Error {
	readonly status?: number
	readonly code?: string

	constructor(message: string, options?: { status?: number; code?: string }) {
		super(message)
		this.name = 'ApiError'
		this.status = options?.status
		this.code = options?.code
	}
}

export function isNotFoundError(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404
}

/** Unwraps an Eden `{ data, error }` response, throwing an ApiError with the server's message on failure. */
export function unwrap<T>(result: {
	data: T
	error: unknown
}): Exclude<T, null | { error: string; message: string }> {
	if (result.error) {
		const err = typeof result.error === 'object' ? result.error : null
		const status = err && 'status' in err && typeof err.status === 'number' ? err.status : undefined
		const value = err && 'value' in err ? err.value : undefined
		const code =
			value && typeof value === 'object' && 'error' in value && typeof value.error === 'string'
				? value.error
				: undefined
		const message =
			value && typeof value === 'object' && 'message' in value && typeof value.message === 'string'
				? value.message
				: result.error instanceof Error
					? result.error.message
					: 'Request failed.'
		throw new ApiError(message, { status, code })
	}
	return result.data as Exclude<T, null | { error: string; message: string }>
}
