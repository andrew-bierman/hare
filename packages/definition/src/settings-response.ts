import { baseSettingsResponse, REASONING_EFFORTS } from '@hare/kit/browser'
import { z } from 'zod'
import { EffectiveLegSamplingSchema, PROMPT_CACHING_MODES } from './sampling'
import { MESSAGE_CONCURRENCY, PROVIDER_DEFAULT, VOICE_MODES } from './schema'

/** Effective compaction layer: a null threshold is one the session does not run (L1). */
const EffectiveCompactionSchema = z.object({
	enabled: z.boolean(),
	compactAfterTokens: z.number().nullable(),
	keepRecentTokens: z.number().nullable(),
	summaryRoundTokens: z.number().nullable(),
	summaryTimeoutMs: z.number().nullable(),
	overflowGuardTokens: z.number().nullable(),
})

/**
 * What HareChat's `getSettings` callable returns, shared by the agent and hare-web. Fields added later need a
 * `.default()`, so an agent still on the previous build answers in a shape the app parses.
 */
export const hareSettingsResponse = baseSettingsResponse.extend({
	/** The active definition as the agent runs it; null when the agent has no version yet. */
	agent: z
		.object({
			id: z.string(),
			versionId: z.string(),
			versionNumber: z.number(),
			model: z.string(),
			fallbackModel: z.string(),
			/** The effort the chat model is sent, or `provider-default` when none is sent (L1). */
			effort: z.enum([...REASONING_EFFORTS, PROVIDER_DEFAULT]),
			fallbackEffort: z.enum([...REASONING_EFFORTS, PROVIDER_DEFAULT]),
			requestTimeoutMs: z.number(),
			messageConcurrency: z.enum(MESSAGE_CONCURRENCY),
			voiceEnabled: z.boolean().default(false),
			voiceMode: z.enum(VOICE_MODES).default('pipeline'),
			liveModel: z.string().nullable().default(null),
			voiceInterruptOnSpeech: z.boolean().default(false),
			/**
			 * Whether the fallback model answers when the chat model fails. False when they are the same model, and
			 * when the chat model runs on the organization's own key and the fallback would bill Hare credits.
			 */
			fallbackApplies: z.boolean().default(true),
			gatewayEnabled: z.boolean().default(false),
			gatewayLogPayloads: z.boolean().default(false),
			gatewayMaxAttempts: z.number().int().min(1).max(5).nullable().default(null),
			hasResponseSchema: z.boolean().default(false),
			promptCaching: z.enum(PROMPT_CACHING_MODES).default('unsupported'),
			sampling: z
				.object({
					primary: EffectiveLegSamplingSchema,
					fallback: EffectiveLegSamplingSchema,
				})
				.nullable()
				.default(null),
			tracingEnabled: z.boolean().default(false),
			tracingContent: z.boolean().default(false),
			tracingSource: z.enum(['none', 'endpoint', 'binding']).default('none'),
			/** Native session compaction as the agent has armed it; nulls are layers that do not run (L1). */
			compaction: EffectiveCompactionSchema.nullable().default(null),
		})
		.nullable()
		.default(null),
})
export type HareSettingsResponse = z.output<typeof hareSettingsResponse>
