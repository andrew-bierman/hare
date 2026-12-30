import { REASONING_EFFORTS } from '@hare/kit/browser'
import { z } from 'zod'
import { AgentDefinitionV1, PROVIDER_DEFAULT } from './schema'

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
			/** The active version's IANA timezone (`UTC` until one is set); reminders and "today" use it. */
			timezone: z.string(),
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

/** `GET /api/v1/catalog/{kind}`: offered models with integer micro-USD prices, efforts and voices. */
export const apiV1Catalog = z.object({
	kind: z.enum(['chat', 'tts', 'stt']),
	models: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			/** Integer micro-USD: per million tokens for chat, or `{ [unit]: micro-USD }` for voice. */
			price: z.record(z.string(), z.number().int()),
			contextWindow: z.number().int().nullable(),
			maxOutputTokens: z.number().int().nullable().optional(),
			supportsVision: z.boolean().optional(),
			supportsStructuredOutput: z.boolean().optional(),
			supportsReasoning: z.boolean().optional(),
			cacheWrite: z.number().int().nullable().optional(),
			efforts: z.array(z.string()),
			voices: z.array(z.string()),
			deprecationDate: z.string().nullable(),
		}),
	),
})

/** One offered model, as the live catalog and the settings spec carry it. */
export type CatalogModel = z.infer<typeof apiV1Catalog>['models'][number]

/** `GET /api/v1/orgs/{orgId}/agents/{agentId}/definition`: the active version and effective settings. */
export const apiV1AgentDefinition = z.object({
	agent: z.object({
		id: z.string(),
		name: z.string(),
		versionNumber: z.number().int().nullable(),
	}),
	canEdit: z.boolean(),
	definition: AgentDefinitionV1,
	/** The effort each of the definition's models is sent, computed as HareChat computes it (L1). */
	sent: z.object({
		model: z.enum([...REASONING_EFFORTS, PROVIDER_DEFAULT]),
		fallback: z.enum([...REASONING_EFFORTS, PROVIDER_DEFAULT]),
	}),
})

/** `POST /api/v1/orgs/{orgId}/agents/{agentId}/versions`: the newly created active version. */
export const apiV1SaveVersion = z.object({
	versionId: z.string(),
	versionNumber: z.number().int(),
})

/** One saved version of an agent, without its definition. */
export const apiV1AgentVersionSummary = z.object({
	id: z.string(),
	number: z.number().int(),
	/** ISO 8601. */
	createdAt: z.string(),
	/** Who saved it; null when unrecorded, and `name` is null once that account is deleted. */
	createdBy: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
	active: z.boolean(),
})

/**
 * `GET /api/v1/orgs/{orgId}/agents/{agentId}/versions`: the agent's versions, newest first. Pass
 * `nextBefore` as `before` for the next page; it is null on the last page.
 */
export const apiV1AgentVersions = z.object({
	versions: z.array(apiV1AgentVersionSummary),
	nextBefore: z.number().int().nullable(),
})

/**
 * `GET /api/v1/orgs/{orgId}/agents/{agentId}/versions/{versionId}`: one version and its definition.
 * `definition` is null, and `problem` says why, when the stored definition no longer parses.
 */
export const apiV1AgentVersion = z.object({
	version: apiV1AgentVersionSummary,
	definition: AgentDefinitionV1.nullable(),
	problem: z.string().nullable(),
})

/**
 * `POST /api/v1/orgs/{orgId}/agents/{agentId}/versions/{versionId}/restore`: the new active version,
 * a copy of version `restoredFromNumber`.
 */
export const apiV1RestoreVersion = apiV1SaveVersion.extend({
	restoredFromNumber: z.number().int(),
})

/** `GET /api/v1/orgs/{orgId}/agents/{agentId}/settings-spec`: the server-built json-render settings form. */
export const apiV1SettingsSpec = z.object({
	agent: z.object({
		id: z.string(),
		name: z.string(),
		versionNumber: z.number().int().nullable(),
	}),
	canEdit: z.boolean(),
	spec: z.object({
		root: z.string(),
		elements: z.record(
			z.string(),
			z.object({
				type: z.string(),
				props: z.record(z.string(), z.unknown()),
				children: z.array(z.string()).optional(),
			}),
		),
		state: z.object({ definition: AgentDefinitionV1 }),
	}),
})

/** Every non-2xx `/api/v1` response. */
export const apiV1Error = z.object({ error: z.string(), message: z.string() })

export const API_V1_SCHEMAS = {
	me: apiV1Me,
	agents: apiV1Agents,
	connectToken: apiV1ConnectToken,
	catalog: apiV1Catalog,
	agentDefinition: apiV1AgentDefinition,
	saveVersion: apiV1SaveVersion,
	agentVersions: apiV1AgentVersions,
	agentVersion: apiV1AgentVersion,
	restoreVersion: apiV1RestoreVersion,
	settingsSpec: apiV1SettingsSpec,
	error: apiV1Error,
} as const
