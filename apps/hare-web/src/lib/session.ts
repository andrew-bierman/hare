import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { getAuth } from './auth-guards'

/** The current session (or null), for route `beforeLoad` checks. */
export const getSession = createServerFn({ method: 'GET' }).handler(() =>
	getAuth().api.getSession({ headers: new Headers(getRequestHeaders()) }),
)
