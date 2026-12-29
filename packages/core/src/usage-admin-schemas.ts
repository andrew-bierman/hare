import { usdToMicroUsd } from '@hare/kit/browser'
import { z } from 'zod'
import { OperationError } from './operation'

export const EmptyInput = z.void().or(z.undefined())
const OrgStatusSchema = z.enum(['active', 'suspended'])
const LedgerKindSchema = z.enum(['grant', 'charge', 'adjust'])

export const IsPlatformAdminOutput = z.object({
	isPlatformAdmin: z.boolean(),
})

export const UsageSummaryOutput = z.object({
	organizationId: z.string(),
	mode: z.enum(['hosted', 'self']),
	balanceMicroUsd: z.number(),
	dailyCapMicroUsd: z.number().nullable(),
	markupBps: z.number(),
	voiceEnabled: z.boolean(),
	status: OrgStatusSchema,
	timezone: z.string(),
	canManageTimezone: z.boolean(),
	todayStartMs: z.number(),
	todayOrgSpendMicroUsd: z.number(),
	todayByAgent: z.array(
		z.object({
			agentId: z.string(),
			agentName: z.string(),
			spendMicroUsd: z.number(),
		}),
	),
})

export const SetOrgTimezoneOutput = z.object({
	timezone: z.string(),
})

export const DailySpendOutput = z.object({
	timeZone: z.string(),
	days: z.array(
		z.object({
			date: z.string(),
			spendMicroUsd: z.number(),
		}),
	),
	turnsToday: z.number(),
	lastActivityByAgent: z.record(z.string(), z.number()),
})

export const LedgerEntriesOutput = z.object({
	items: z.array(
		z.object({
			id: z.string(),
			kind: LedgerKindSchema,
			microUsd: z.number(),
			baseMicroUsd: z.number().nullable(),
			ref: z.string(),
			agentId: z.string().nullable(),
			agentName: z.string().nullable(),
			turnId: z.string().nullable(),
			step: z.number().nullable(),
			meter: z.string().nullable(),
			model: z.string().nullable(),
			fallback: z.boolean(),
			credential: z.string().nullable(),
			costSource: z.string().nullable(),
			adjusts: z.string().nullable(),
			at: z.number(),
		}),
	),
	total: z.number(),
	page: z.number(),
	pageSize: z.number(),
})

export const AdminOrgsOutput = z.array(
	z.object({
		id: z.string(),
		name: z.string(),
		slug: z.string(),
		createdAt: z.number(),
		balanceMicroUsd: z.number(),
		dailyCapMicroUsd: z.number().nullable(),
		markupBps: z.number(),
		voiceEnabled: z.boolean(),
		status: OrgStatusSchema,
	}),
)

export const AdminReconcileRunsOutput = z.array(
	z.object({
		id: z.string(),
		windowStart: z.number(),
		windowEnd: z.number(),
		organizationId: z.string(),
		organizationName: z.string(),
		ledgerBaseMicroUsd: z.number(),
		gatewayMicroUsd: z.number().nullable(),
		gatewayChecked: z.boolean(),
		balanceDriftMicroUsd: z.number(),
		status: z.enum(['ok', 'drift']),
		at: z.number(),
	}),
)

export const GrantCreditsOutput = z.object({
	posted: z.boolean(),
	microUsd: z.number(),
	ref: z.string(),
})

export const SetOrgCapsOutput = z.object({
	ok: z.literal(true),
	dailyCapMicroUsd: z.number().nullable(),
	markupBps: z.number(),
})

export const SetOrgSuspendedOutput = z.object({
	ok: z.literal(true),
	status: OrgStatusSchema,
})

export const SetOrgVoiceOutput = z.object({
	ok: z.literal(true),
	voiceEnabled: z.boolean(),
})

export function parseUsdInput(value: string, label: string): number {
	try {
		return usdToMicroUsd(value)
	} catch {
		throw new OperationError(
			'BAD_REQUEST',
			`${label} must be a valid USD amount (up to 6 decimal places).`,
		)
	}
}
