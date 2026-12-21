// Server function for the public landing page; logic lives in landing.server.ts.
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { createIsomorphicFn, createServerFn } from '@tanstack/react-start'
import { loadLandingData } from './landing.server'

export const getLandingDataServerFn = createServerFn({ method: 'GET' }).handler(() =>
	loadLandingData({ env, db: createDb(env.DB) }),
)

export const getLandingData = createIsomorphicFn()
	.server(() => loadLandingData({ env, db: createDb(env.DB) }))
	.client(() => getLandingDataServerFn())
