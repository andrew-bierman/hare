// Request context shared by server functions. Agent operations moved to @hare/core.
import { env } from 'cloudflare:workers'
import { createDb, type Db } from '@hare/data'
import { type HareMode, type ModelSearch, parseHareMode } from '@hare/kit'
import { getRequestHeaders } from '@tanstack/react-start/server'
import type { Auth } from './auth'
import { getAuth } from './auth-guards'

export interface Ctx {
	auth: Auth
	headers: Headers
	db: Db
	ai?: ModelSearch
	mode?: HareMode
}

/** The request's auth, headers, db, and mode, inside a server function. */
export const requestCtx = (): Ctx => ({
	auth: getAuth(),
	headers: new Headers(getRequestHeaders()),
	db: createDb(env.DB),
	mode: parseHareMode(env.HARE_MODE),
})
