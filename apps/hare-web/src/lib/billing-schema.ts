import { isTimeZone } from '@hare/kit/browser'
import { z } from 'zod'

export const UsageSummaryInput = z.object({
	detectedTimezone: z.string().refine(isTimeZone, 'Not an IANA time zone').optional(),
})
export type UsageSummaryInput = z.infer<typeof UsageSummaryInput>

export const SetOrgTimezoneInput = z.object({
	timezone: z.string().refine(isTimeZone, 'Not an IANA time zone'),
})
export type SetOrgTimezoneInput = z.infer<typeof SetOrgTimezoneInput>

export const UsageEntriesInput = z.object({
	page: z.number().int().min(0).default(0),
	pageSize: z.number().int().min(1).max(100).default(25),
})
export type UsageEntriesInput = z.infer<typeof UsageEntriesInput>

export const GrantCreditsInput = z.object({
	orgId: z.string().min(1),
	/** Positive decimal USD string, e.g. "10" or "2.50" (parsed strictly to integer micro-USD server-side). */
	amountUsd: z.string().trim().min(1, 'Enter an amount in USD.'),
	/** Optional idempotency key minted by the form (`grant:<uuid>`). */
	ref: z
		.string()
		.regex(/^grant:[A-Za-z0-9-]+$/, 'Invalid grant reference.')
		.optional(),
})
export type GrantCreditsInput = z.infer<typeof GrantCreditsInput>

export const SetOrgCapsInput = z.object({
	orgId: z.string().min(1),
	/** Decimal USD string, or null / empty string to remove the cap. */
	dailyCapUsd: z.string().trim().nullable(),
	/** Integer basis points (10 000 = 1.00×, 12 500 = 1.25×). */
	// At least 1× so an org is never billed below cost; comp usage with a credit grant instead.
	markupBps: z.number().int().min(10_000).max(1_000_000),
})
export type SetOrgCapsInput = z.infer<typeof SetOrgCapsInput>

export const SetOrgSuspendedInput = z.object({
	orgId: z.string().min(1),
	suspended: z.boolean(),
})
export type SetOrgSuspendedInput = z.infer<typeof SetOrgSuspendedInput>

export const SetOrgVoiceInput = z.object({
	orgId: z.string().min(1),
	enabled: z.boolean(),
})
export type SetOrgVoiceInput = z.infer<typeof SetOrgVoiceInput>
