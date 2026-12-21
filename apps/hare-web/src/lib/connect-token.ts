// Connect tokens: what the browser presents to hare-agents to open its thread with an agent.
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import {
	CONNECT_AUDIENCE,
	CONNECT_TOKEN_TTL,
	type ConnectClaims,
	connectInstanceName,
} from '@hare/data/connect'
import { agents, orgBilling } from '@hare/data/schema'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { APIError } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import type { Auth } from './auth'
import { getAuth, requireMember } from './auth-guards'

/**
 * Signs a connect token for the caller's own thread with an agent in their active org. Refuses a
 * non-member, an agent in another org, a suspended agent or org, and an org without credit.
 */
export async function issueConnectToken(options: {
	auth: Auth
	headers: Headers
	db: ReturnType<typeof createDb>
	agentId: string
}) {
	const { auth, headers, db, agentId } = options
	const { user, organizationId } = await requireMember({ auth, headers })
	const [row] = await db
		.select({ agentStatus: agents.status, billing: orgBilling })
		.from(agents)
		.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
		.where(and(eq(agents.id, agentId), eq(agents.organizationId, organizationId)))
		.limit(1)
	if (!row) throw new APIError('NOT_FOUND', { message: 'No such agent in this organization.' })
	if (row.agentStatus !== 'active')
		throw new APIError('FORBIDDEN', { message: 'This agent is suspended.' })
	if (row.billing?.status !== 'active')
		throw new APIError('FORBIDDEN', { message: 'This organization is suspended.' })
	if (row.billing.balanceMicroUsd <= 0)
		throw new APIError('PAYMENT_REQUIRED', { message: 'This organization is out of credit.' })

	const claims: ConnectClaims = {
		sub: user.id,
		oid: organizationId,
		aid: agentId,
		cls: 'hare-chat',
		do: connectInstanceName(agentId, user.id),
	}
	const { token } = await auth.api.signJWT({
		body: {
			// signJWT leaves `iat` out unless the payload carries it; exp counts from it.
			payload: { ...claims, aud: CONNECT_AUDIENCE, iat: Math.floor(Date.now() / 1000) },
			overrideOptions: { jwt: { expirationTime: CONNECT_TOKEN_TTL } },
		},
	})
	return { token, agent: claims.cls, name: claims.do }
}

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
		}),
	)
