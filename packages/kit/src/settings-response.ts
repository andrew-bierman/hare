/**
 * The settings-response schema pattern from Tern `src/agent/settings-response.ts`:
 * what an agent's settings callable returns is one zod schema the agent and
 * the app share. The agent's return value is checked against it at compile
 * time (`satisfies z.input<typeof schema>`); the app parses every response.
 *
 * After a deploy the app can be talking to an agent still on the previous
 * build for a few minutes, so a field added to such a schema needs a
 * `.default()`: an older agent's response then parses, with the default in
 * its place. The building blocks below are the parts every Hare settings
 * response shares; the full schema is composed where the fields are known.
 */
import { z } from 'zod'
import { REASONING_EFFORTS } from './catalog'

export const modelPrice = z.object({
	input: z.number(),
	cachedInput: z.number(),
	output: z.number(),
})
export const voicePrice = z.object({ usd: z.number(), unit: z.string() }).nullable()
export const reasoningEffort = z.enum(REASONING_EFFORTS)

/** A deployed build of the Worker, from its version metadata binding. */
export const workerVersion = z.object({
	id: z.string(),
	tag: z.string(),
	timestamp: z.string(),
})
export type WorkerVersion = z.infer<typeof workerVersion>

/** The `<meta>` name the Worker stamps the app's HTML with: the build that served the page, as JSON. */
export const VERSION_META = 'hare-version'

/** A stored catalog's freshness. */
export const catalogStatus = z.object({
	source: z.enum(['live', 'seed']),
	fetchedAt: z.number().nullable(),
	lastError: z.string().nullable(),
	lastAttemptAt: z.number().nullable(),
})

/** A chat model a picker offers, with the effort actually sent (null: provider default). */
export const offeredModel = z.object({
	id: z.string(),
	label: z.string(),
	price: modelPrice.nullable(),
	contextWindow: z.number().nullable(),
	deprecationDate: z.string().nullable(),
	efforts: z.array(reasoningEffort).default([]),
	effort: reasoningEffort.nullable().default(null),
})

/**
 * The fields every agent's settings response carries. Extend it with
 * `.extend({...})`, giving each later-added field a `.default()`.
 */
export const baseSettingsResponse = z.object({
	models: z.array(offeredModel),
	catalog: catalogStatus,
	ttsModels: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			price: voicePrice,
			speakers: z.array(z.string()).readonly(),
		}),
	),
	sttModels: z.array(z.object({ id: z.string(), label: z.string(), price: voicePrice })),
	/** The build the agent is running; null from an agent older than this field. */
	version: workerVersion.nullable().default(null),
})
export type BaseSettingsResponse = z.output<typeof baseSettingsResponse>
