import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { authClient } from './auth-client'
import { getAuth } from './auth-guards'

/** The current session (or null), for route `beforeLoad` checks: read in place on the server,
 * through the Better Auth client in the browser. */
export const getSession = createIsomorphicFn()
	.server(() => getAuth().api.getSession({ headers: new Headers(getRequestHeaders()) }))
	.client(async () => (await authClient.getSession()).data)
