import { REASONING_EFFORTS, RUN_STATUSES, RUN_TRIGGERS } from '@hare/kit/browser'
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
				visible: z
					.object({ $state: z.string(), eq: z.string().optional(), neq: z.string().optional() })
					.optional(),
			}),
		),
		state: z.object({ definition: AgentDefinitionV1 }),
	}),
})

const activityRun = z.object({
	id: z.string(),
	agentId: z.string(),
	agentName: z.string(),
	trigger: z.enum(RUN_TRIGGERS),
	status: z.enum(RUN_STATUSES),
	/** The model the run asked for. */
	model: z.string(),
	/** Epoch milliseconds. */
	startedAt: z.number().int(),
	/** Epoch milliseconds; null while running. */
	endedAt: z.number().int().nullable(),
	/** Null while running. */
	durationMs: z.number().int().nullable(),
	/** Input and output tokens so far. */
	tokens: z.number().int(),
	toolCalls: z.number().int(),
	toolFailures: z.number().int(),
})
export type ActivityRun = z.infer<typeof activityRun>

/**
 * `GET /api/v1/orgs/{orgId}/activity`: what the org's agents are doing and how it went, over the last `days`
 * calendar days in the org's timezone. Counts and timings only, never message content.
 */
export const apiV1Activity = z.object({
	timeZone: z.string(),
	days: z.number().int(),
	/** Runs in progress now, newest first. */
	live: z.array(activityRun),
	/** The latest finished runs, newest first. */
	recent: z.array(activityRun),
	/** Finished runs in the window, apart from `inputTokens`, `outputTokens` and tool counts, which cover all. */
	totals: z.object({
		runs: z.number().int(),
		completed: z.number().int(),
		/** `error` and `interrupted`. */
		failed: z.number().int(),
		/** `aborted`. */
		stopped: z.number().int(),
		/** Median over completed runs; null without one. */
		medianDurationMs: z.number().int().nullable(),
		inputTokens: z.number().int(),
		outputTokens: z.number().int(),
		toolCalls: z.number().int(),
		toolFailures: z.number().int(),
	}),
	/** Agents by runs started in the window, busiest first. */
	topAgents: z.array(
		z.object({
			agentId: z.string(),
			agentName: z.string(),
			runs: z.number().int(),
			failed: z.number().int(),
			tokens: z.number().int(),
			/** Epoch milliseconds. */
			lastRunAt: z.number().int(),
		}),
	),
	/** Tools by calls in the window, most used first. */
	tools: z.array(
		z.object({
			tool: z.string(),
			/** The MCP server that offers the tool; null for one of Hare's own. */
			server: z.string().nullable(),
			calls: z.number().int(),
			failures: z.number().int(),
		}),
	),
	/** Webhook endpoints, and agents whose schedule ran in the window; the latest activity first. */
	triggers: z.array(
		z.object({
			agentId: z.string(),
			agentName: z.string(),
			kind: z.enum(['schedule', 'webhook']),
			runs: z.number().int(),
			failed: z.number().int(),
			/** Epoch milliseconds; null when it started no run in the window. */
			lastRunAt: z.number().int().nullable(),
			/** Whether a webhook endpoint accepts events; null for a schedule. */
			enabled: z.boolean().nullable(),
			/** How the latest webhook delivery went; null for a schedule or before the first delivery. */
			lastDelivery: z.enum(['accepted', 'duplicate', 'rejected']).nullable(),
			/** Epoch milliseconds of the latest rejected delivery, even after a later accepted one; null without any. */
			lastRejectedAt: z.number().int().nullable(),
			/** Why that delivery was rejected. */
			lastRejectionReason: z
				.enum([
					'missing_headers',
					'invalid_timestamp',
					'timestamp_out_of_window',
					'no_v1_signature',
					'invalid_secret',
					'signature_mismatch',
					'member_left',
				])
				.nullable(),
		}),
	),
	/** One entry per day, oldest first, ending today. */
	daily: z.array(
		z.object({
			/** `YYYY-MM-DD` in `timeZone`. */
			date: z.string(),
			runs: z.number().int(),
			failed: z.number().int(),
			tokens: z.number().int(),
		}),
	),
})
export type Activity = z.infer<typeof apiV1Activity>

/** Every non-2xx `/api/v1` response. */
export const apiV1Error = z.object({ error: z.string(), message: z.string() })

export const API_V1_SCHEMAS = {
	me: apiV1Me,
	agents: apiV1Agents,
	connectToken: apiV1ConnectToken,
	catalog: apiV1Catalog,
	agentDefinition: apiV1AgentDefinition,
	saveVersion: apiV1SaveVersion,
	settingsSpec: apiV1SettingsSpec,
	activity: apiV1Activity,
	error: apiV1Error,
} as const
