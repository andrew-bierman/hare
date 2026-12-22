import { baseSettingsResponse, REASONING_EFFORTS } from '@hare/kit/browser'
import { z } from 'zod'
import { EffectiveLegSamplingSchema, PROMPT_CACHING_MODES } from './sampling'
import { MESSAGE_CONCURRENCY, PROVIDER_DEFAULT } from './schema'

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
		})
		.nullable()
		.default(null),
})
export type HareSettingsResponse = z.output<typeof hareSettingsResponse>
