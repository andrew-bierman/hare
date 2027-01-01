// Input schemas and role lists safe for the browser bundle (no db, no Elysia).
import { isTimeZone } from '@hare/kit/browser'
import { z } from 'zod'

export type OrgRole = 'owner' | 'admin' | 'member'

/** Who may create and edit agents (every member chats). */
export const AGENT_ADMIN_ROLES: OrgRole[] = ['owner', 'admin']

export const CreateAgentInput = z.object({
	templateId: z.string().min(1),
	name: z.string().trim().min(1, 'Name is required').max(80),
	modelId: z.string().min(1, 'Pick a model'),
	/** Creator's browser IANA timezone; defaults to UTC when omitted. */
	timezone: z.string().refine(isTimeZone, 'Not an IANA time zone').optional(),
})
export type CreateAgentInput = z.infer<typeof CreateAgentInput>

export const InviteIdInput = z.object({ invitationId: z.string().min(1) })
export type InviteIdInput = z.infer<typeof InviteIdInput>

export const AgentIdInput = z.object({ agentId: z.string().min(1) })
export type AgentIdInput = z.infer<typeof AgentIdInput>

/** Body for saving an agent version (`agentId` comes from the route path). */
export const SaveAgentBodyInput = z.object({
	definition: z.unknown(),
	/** The `versionNumber` the edit started from. The save is refused when the agent has moved on. */
	expectedVersion: z
		.number()
		.int()
		.min(1)
		.optional()
		.describe('Refuse the save unless this is still the latest version number'),
})
export type SaveAgentBodyInput = z.infer<typeof SaveAgentBodyInput>

/** Save takes the whole definition; the server parses it with `AgentDefinitionV1` and checks the catalog. */
export const SaveAgentInput = SaveAgentBodyInput.extend({ agentId: z.string().min(1) })
export type SaveAgentInput = z.infer<typeof SaveAgentInput>

export const ListAgentVersionsQuery = z.object({
	/** Newest first. */
	limit: z.coerce.number().int().min(1).max(50).default(20),
})
export const ListAgentVersionsInput = ListAgentVersionsQuery.extend({ agentId: z.string().min(1) })

export const RestoreAgentVersionBody = z.object({
	versionNumber: z.number().int().min(1).describe('The version to go back to'),
})
export const RestoreAgentVersionInput = RestoreAgentVersionBody.extend({
	agentId: z.string().min(1),
})
export const UsageSummaryInput = z.object({
	detectedTimezone: z.string().refine(isTimeZone, 'Not an IANA time zone').optional(),
})
export type UsageSummaryInput = z.infer<typeof UsageSummaryInput>

export const DailySpendInput = z.object({
	days: z.coerce.number().int().min(1).max(90).optional(),
})
export type DailySpendInput = z.infer<typeof DailySpendInput>

/** `days` counts calendar days in the org's timezone, today included. */
export const ActivityInput = z.object({
	days: z.coerce.number().int().min(1).max(90).default(7),
})
export type ActivityInput = z.infer<typeof ActivityInput>

export const SetOrgTimezoneInput = z.object({
	timezone: z.string().refine(isTimeZone, 'Not an IANA time zone'),
})
export type SetOrgTimezoneInput = z.infer<typeof SetOrgTimezoneInput>

export const UsageEntriesInput = z.object({
	page: z.coerce.number().int().min(0).default(0),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
})
export type UsageEntriesInput = z.infer<typeof UsageEntriesInput>

export const GrantCreditsBody = z.object({
	/** Positive decimal USD string, e.g. "10" or "2.50" (parsed strictly to integer micro-USD server-side). */
	amountUsd: z.string().trim().min(1, 'Enter an amount in USD.'),
	/** Optional idempotency key minted by the form (`grant:<uuid>`). */
	ref: z
		.string()
		.regex(/^grant:[A-Za-z0-9-]+$/, 'Invalid grant reference.')
		.optional(),
})
export type GrantCreditsBody = z.infer<typeof GrantCreditsBody>

export const GrantCreditsInput = GrantCreditsBody.extend({
	orgId: z.string().min(1),
})
export type GrantCreditsInput = z.infer<typeof GrantCreditsInput>

export const SetOrgCapsBody = z.object({
	/** Decimal USD string, or null / empty string to remove the cap. */
	dailyCapUsd: z.string().trim().nullable(),
	/** Integer basis points (10 000 = 1.00×, 12 500 = 1.25×). */
	// At least 1× so an org is never billed below cost; comp usage with a credit grant instead.
	markupBps: z.number().int().min(10_000).max(1_000_000),
})
export type SetOrgCapsBody = z.infer<typeof SetOrgCapsBody>

export const SetOrgCapsInput = SetOrgCapsBody.extend({
	orgId: z.string().min(1),
})
export type SetOrgCapsInput = z.infer<typeof SetOrgCapsInput>

export const SetOrgSuspendedBody = z.object({
	suspended: z.boolean(),
})
export type SetOrgSuspendedBody = z.infer<typeof SetOrgSuspendedBody>

export const SetOrgSuspendedInput = SetOrgSuspendedBody.extend({
	orgId: z.string().min(1),
})
export type SetOrgSuspendedInput = z.infer<typeof SetOrgSuspendedInput>

export const SetOrgVoiceBody = z.object({
	enabled: z.boolean(),
})
export type SetOrgVoiceBody = z.infer<typeof SetOrgVoiceBody>

export const SetOrgVoiceInput = SetOrgVoiceBody.extend({
	orgId: z.string().min(1),
})
export type SetOrgVoiceInput = z.infer<typeof SetOrgVoiceInput>

/** Why a member reported a chat message. */
export const REPORT_REASONS = [
	'abuse',
	'harassment',
	'hate',
	'sexual',
	'violence',
	'self_harm',
	'spam',
	'illegal',
	'misinformation',
	'other',
] as const
export type ReportReason = (typeof REPORT_REASONS)[number]

/**
 * Report a chat message. `conversationId` identifies the thread (for the agent threads this is the
 * agent id); `agentId` is accepted as an alias so native/web clients can send what they have.
 */
export const ReportMessageInput = z
	.object({
		messageId: z.string().trim().min(1, 'Message id is required.').max(256),
		conversationId: z.string().trim().min(1).max(256).optional(),
		agentId: z.string().trim().min(1).max(256).optional(),
		reason: z.enum(REPORT_REASONS).default('other'),
		details: z.string().trim().max(2000, 'Details must be 2000 characters or fewer.').optional(),
	})
	.refine((value) => Boolean(value.conversationId ?? value.agentId), {
		message: 'Conversation id is required.',
		path: ['conversationId'],
	})
export type ReportMessageInput = z.infer<typeof ReportMessageInput>

export const SignInConfigOutput = z.object({
	mode: z.enum(['hosted', 'self']),
	githubConfigured: z.boolean(),
	appleConfigured: z.boolean(),
	emailPasswordEnabled: z.boolean(),
	/** Whether a sign-in link can be emailed, and how many minutes one works for. */
	emailLinkEnabled: z.boolean(),
	emailLinkMinutes: z.number().int().positive(),
})
export type SignInConfig = z.infer<typeof SignInConfigOutput>

export const PricedChatModelSchema = z.object({
	id: z.string(),
	label: z.string(),
	kind: z.literal('chat'),
	price: z.object({
		input: z.number(),
		cachedInput: z.number().optional(),
		output: z.number(),
	}),
})
export type PricedChatModel = z.infer<typeof PricedChatModelSchema>

export const PricedVoiceModelSchema = z.object({
	id: z.string(),
	label: z.string(),
	kind: z.enum(['tts', 'stt']),
	/** Marked-up integer micro-USD keyed by the catalog's exact unit string. */
	price: z.record(z.string(), z.number()),
})
export type PricedVoiceModel = z.infer<typeof PricedVoiceModelSchema>

export const LandingDataOutput = z.discriminatedUnion('launched', [
	z.object({ launched: z.literal(false) }),
	z.object({
		launched: z.literal(true),
		markupBps: z.number(),
		chat: z.array(PricedChatModelSchema),
		tts: z.array(PricedVoiceModelSchema),
		stt: z.array(PricedVoiceModelSchema),
	}),
])
export type LandingData = z.infer<typeof LandingDataOutput>

export const MCP_SCOPES = ['hare:read', 'hare:write', 'hare:admin'] as const
export type McpScope = (typeof MCP_SCOPES)[number]

export interface McpScopeInfo {
	scope: McpScope
	label: string
	description: string
	adminOnly?: boolean
}

export const MCP_SCOPE_CATALOG: Record<McpScope, McpScopeInfo> = {
	'hare:read': {
		scope: 'hare:read',
		label: 'Read your workspace',
		description: 'View agents, settings, members, usage summaries, and ledger entries.',
	},
	'hare:write': {
		scope: 'hare:write',
		label: 'Make changes',
		description: 'Create and update agents, change organization timezone, and manage invite links.',
	},
	'hare:admin': {
		scope: 'hare:admin',
		label: 'Platform administration',
		description:
			'View all organizations, grant credits, set spend caps, suspend orgs, and toggle voice.',
		adminOnly: true,
	},
}

export function isMcpScope(value: string): value is McpScope {
	return (MCP_SCOPES as readonly string[]).includes(value)
}
