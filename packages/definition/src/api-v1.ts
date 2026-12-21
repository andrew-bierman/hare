import { z } from 'zod'

/**
 * Response bodies of hare-web's `/api/v1`, the JSON API native clients call with an OAuth bearer (S0, plan
 * §6b). Like the definition, each is published as JSON Schema in `schema/` and changes only with a snapshot
 * update. Fields added later need a `.default()` or `.nullable()` so older apps keep decoding.
 */
export const orgRole = z.enum(['owner', 'admin', 'member'])

/** `GET /api/v1/me`: the signed-in user and every org they belong to, oldest membership first. */
export const apiV1Me = z.object({
	user: z.object({
		id: z.string(),
		name: z.string(),
		email: z.string(),
		image: z.string().nullable(),
	}),
	orgs: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string(), role: orgRole })),
})

/** `GET /api/v1/orgs/{orgId}/agents`: the org's agents, newest first, and the caller's role there. */
export const apiV1Agents = z.object({
	role: orgRole,
	agents: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			templateId: z.string(),
			status: z.enum(['active', 'suspended']),
			/** ISO 8601. */
			createdAt: z.string(),
			/** The chat model of the active version; null before the first version. */
			modelId: z.string().nullable(),
		}),
	),
})

/**
 * `POST /api/v1/orgs/{orgId}/agents/{agentId}/connect-token`: the same five-minute token `connectToken`
 * issues. Connect to `/agents/{agent}/{name}?hare_token={token}`; fetch a fresh one on every reconnect.
 */
export const apiV1ConnectToken = z.object({
	token: z.string(),
	agent: z.literal('hare-chat'),
	name: z.string(),
})

/** Every non-2xx `/api/v1` response. */
export const apiV1Error = z.object({ error: z.string(), message: z.string() })

export const API_V1_SCHEMAS = {
	me: apiV1Me,
	agents: apiV1Agents,
	connectToken: apiV1ConnectToken,
	error: apiV1Error,
} as const
