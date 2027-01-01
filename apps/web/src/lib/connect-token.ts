// Connect tokens: what the browser presents to hare-agents to open its thread with an agent.
import { agentRefusal, type createDb } from '@hare/data'
import {
	CONNECT_AUDIENCE,
	CONNECT_TOKEN_TTL,
	type ConnectClaims,
	connectInstanceName,
} from '@hare/data/connect'
import { REFUSALS } from '@hare/data/refusals'
import { agents, orgBilling } from '@hare/data/schema'
import type { HareMode } from '@hare/kit'
import { APIError } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import type { Auth } from './auth'
import { requireMember } from './auth-guards'

/**
 * Signs a connect token for the caller's own thread with an agent in their active org. Refuses a
 * non-member, an agent in another org, a suspended agent or org, and an org without credit.
 */
export async function issueConnectToken(options: {
	auth: Auth
	headers: Headers
	db: ReturnType<typeof createDb>
	agentId: string
	mode?: HareMode
}) {
	const { user, organizationId } = await requireMember(options)
	return signConnectToken({ ...options, userId: user.id, organizationId })
}

/**
 * The checks and signing behind `issueConnectToken`, for a caller whose membership in `organizationId`
 * is already established (the session guard, or the `/api/v1` bearer).
 */
export async function signConnectToken(options: {
	auth: Auth
	db: ReturnType<typeof createDb>
	userId: string
	organizationId: string
	agentId: string
	mode?: HareMode
}) {
	const { auth, db, userId, organizationId, agentId, mode } = options
	const [row] = await db
		.select({ agentStatus: agents.status, archivedAt: agents.archivedAt, billing: orgBilling })
		.from(agents)
		.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
		.where(and(eq(agents.id, agentId), eq(agents.organizationId, organizationId)))
		.limit(1)
	if (!row) throw new APIError('NOT_FOUND', { message: 'No such agent in this organization.' })
	if (row.billing?.status !== 'active')
		throw new APIError('FORBIDDEN', { message: REFUSALS.org_suspended })
	const refusal = agentRefusal({ status: row.agentStatus, archivedAt: row.archivedAt })
	if (refusal) throw new APIError('FORBIDDEN', { message: REFUSALS[refusal] })
	if (mode !== 'self' && row.billing.balanceMicroUsd <= 0)
		throw new APIError('PAYMENT_REQUIRED', { message: 'This organization is out of credit.' })

	const claims: ConnectClaims = {
		sub: userId,
		oid: organizationId,
		aid: agentId,
		cls: 'hare-chat',
		do: connectInstanceName(agentId, userId),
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
