import { queryOptions } from '@tanstack/react-query'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { authClient } from './auth-client'
import { getAuth } from './auth-guards'

/** The current session (or null), for route `beforeLoad` checks: read in place on the server,
 * through the Better Auth client in the browser. Throws on transport/server errors so a transient
 * failure is never mistaken for a signed-out state. */
export const getSession = createIsomorphicFn()
	.server(() => getAuth().api.getSession({ headers: new Headers(getRequestHeaders()) }))
	.client(async () => {
		const res = await authClient.getSession()
		if (res.error) {
			throw new Error(res.error.message || 'Could not verify session.')
		}
		return res.data
	})

export const sessionQuery = queryOptions({
	queryKey: ['auth', 'session'] as const,
	queryFn: () => getSession(),
	staleTime: 30_000,
})
