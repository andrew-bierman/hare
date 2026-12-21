// Request context shared by server functions. Agent operations moved to @hare/core.
import { env } from 'cloudflare:workers'
import { createDb, type Db } from '@hare/data'
import type { ModelSearch } from '@hare/kit'
import { getRequestHeaders } from '@tanstack/react-start/server'
import type { Auth } from './auth'
import { getAuth } from './auth-guards'

export interface Ctx {
	auth: Auth
	headers: Headers
	db: Db
	ai?: ModelSearch
}

/** The request's auth, headers and db, inside a server function. */
export const requestCtx = (): Ctx => ({
	auth: getAuth(),
	headers: new Headers(getRequestHeaders()),
	db: createDb(env.DB),
})
