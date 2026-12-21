// The connect-token server function; the logic lives in connect-token.ts, so the browser bundle
// never imports its server modules.
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { parseHareMode } from '@hare/kit'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { getAuth } from './auth-guards'
import { issueConnectToken } from './connect-token'

/** `connectToken({ agentId })`: call it before every (re)connect; tokens last five minutes. */
export const connectToken = createServerFn({ method: 'POST' })
	.validator((input: { agentId: string }) => {
		if (typeof input?.agentId !== 'string' || !input.agentId) throw new Error('agentId is required')
		return { agentId: input.agentId }
	})
	.handler(({ data }) =>
		issueConnectToken({
			auth: getAuth(),
			headers: new Headers(getRequestHeaders()),
			db: createDb(env.DB),
			agentId: data.agentId,
			mode: parseHareMode(env.HARE_MODE),
		}),
	)
