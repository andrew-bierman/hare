// Session, connect-token, landing, and sign-in config operations.
import { type Db, DEFAULT_MARKUP_BPS, offeredModels } from '@hare/data'
import { member, organization } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { apiV1ConnectToken, apiV1Me } from '@hare/definition'
import { chargeMicroUsd, exactCost } from '@hare/kit'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { defineOperation, OperationError } from './operation'
import {
	AgentIdInput,
	type LandingData,
	LandingDataOutput,
	type PricedChatModel,
	type PricedVoiceModel,
	SignInConfigOutput,
} from './schemas'

const EmptyInput = z.void().or(z.undefined())

export const MeOutput = apiV1Me.extend({
	activeOrganizationId: z.string().nullable(),
	isPlatformAdmin: z.boolean(),
})

/** Exact catalog price × markup in basis points, rounded up once (same math as billing). */
export function applyMarkup(microUsd: number, markupBps: number = DEFAULT_MARKUP_BPS): number {
	return chargeMicroUsd(exactCost([{ qty: 1, price: microUsd, per: 1 }]), markupBps)
}

function mapVoiceModels(
	kind: 'tts' | 'stt',
	rows: Awaited<ReturnType<typeof offeredModels>>,
	markupBps: number,
): PricedVoiceModel[] {
	return rows.flatMap((row) => {
		if (!row.price) return []
		const price = Object.fromEntries(
			Object.entries(row.price).map(([unit, raw]) => [unit, applyMarkup(raw, markupBps)]),
		)
		if (Object.keys(price).length === 0) return []
		return [{ id: row.id, label: row.label, kind, price }]
	})
}

export async function loadLandingData(options: {
	launched: boolean
	db: Db
}): Promise<LandingData> {
	if (!options.launched) return { launched: false }

	const markupBps = DEFAULT_MARKUP_BPS
	const [chatRows, ttsRows, sttRows] = await Promise.all([
		offeredModels(options.db, 'chat'),
		offeredModels(options.db, 'tts'),
		offeredModels(options.db, 'stt'),
	])

	const chat: PricedChatModel[] = chatRows.flatMap((row) => {
		if (!row.price || row.price.input === undefined || row.price.output === undefined) return []
		return [
			{
				id: row.id,
				label: row.label,
				kind: 'chat' as const,
				price: {
					input: applyMarkup(row.price.input, markupBps),
					...(row.price.cachedInput !== undefined
						? { cachedInput: applyMarkup(row.price.cachedInput, markupBps) }
						: {}),
					output: applyMarkup(row.price.output, markupBps),
				},
			},
		]
	})

	return {
		launched: true,
		markupBps,
		chat,
		tts: mapVoiceModels('tts', ttsRows, markupBps),
		stt: mapVoiceModels('stt', sttRows, markupBps),
	}
}

export const getMeOp = defineOperation({
	name: 'getMe',
	summary: 'Get the signed-in user, organizations, active org, and platform admin flag',
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/me' },
	input: EmptyInput,
	output: MeOutput,
	run: async (ctx) => {
		const [orgs, isPlatformAdmin] = await Promise.all([
			ctx.db
				.select({
					id: organization.id,
					name: organization.name,
					slug: organization.slug,
					role: member.role,
				})
				.from(member)
				.innerJoin(organization, eq(organization.id, member.organizationId))
				.where(eq(member.userId, ctx.principal.user.id))
				.orderBy(asc(member.createdAt)),
			ctx.principal.isPlatformAdmin(),
		])
		return {
			user: ctx.principal.user,
			orgs: orgs.map((o) => ({ ...o, role: o.role as 'owner' | 'admin' | 'member' })),
			activeOrganizationId: ctx.principal.activeOrganizationId ?? orgs[0]?.id ?? null,
			isPlatformAdmin,
		}
	},
})

export const createConnectTokenOp = defineOperation({
	name: 'createConnectToken',
	summary: 'Issue a five-minute connect token for an agent thread',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/agents/:agentId/connect-token' },
	input: AgentIdInput,
	output: apiV1ConnectToken,
	run: async (ctx, input) => {
		if (!ctx.signConnectToken) {
			throw new Error('signConnectToken dependency is not configured.')
		}
		let organizationId = ctx.principal.activeOrganizationId ?? undefined
		if (!organizationId) {
			const [agentRow] = await ctx.db
				.select({ organizationId: agents.organizationId })
				.from(agents)
				.where(eq(agents.id, input.agentId))
				.limit(1)
			if (!agentRow) throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
			const [membership] = await ctx.db
				.select({ role: member.role })
				.from(member)
				.where(
					and(
						eq(member.userId, ctx.principal.user.id),
						eq(member.organizationId, agentRow.organizationId),
					),
				)
				.limit(1)
			if (!membership) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
			organizationId = agentRow.organizationId
		} else {
			const [membership] = await ctx.db
				.select({ role: member.role })
				.from(member)
				.where(
					and(eq(member.userId, ctx.principal.user.id), eq(member.organizationId, organizationId)),
				)
				.limit(1)
			if (!membership) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		}
		return ctx.signConnectToken({
			userId: ctx.principal.user.id,
			organizationId,
			agentId: input.agentId,
			mode: ctx.mode,
		})
	},
})

export const getLandingDataOp = defineOperation({
	name: 'getLandingData',
	summary: 'Get public landing page pricing data',
	permission: { kind: 'public' },
	mutates: false,
	http: { method: 'GET', path: '/landing' },
	input: EmptyInput,
	output: LandingDataOutput,
	run: async (ctx) => loadLandingData({ launched: Boolean(ctx.launched), db: ctx.db }),
})

export const getSignInConfigOp = defineOperation({
	name: 'getSignInConfig',
	summary: 'Get public non-secret sign-in configuration flags',
	permission: { kind: 'public' },
	mutates: false,
	http: { method: 'GET', path: '/sign-in-config' },
	input: EmptyInput,
	output: SignInConfigOutput,
	run: async (ctx) => {
		if (ctx.signInConfig) return ctx.signInConfig
		return {
			mode: ctx.mode ?? 'hosted',
			githubConfigured: false,
			appleConfigured: false,
			emailPasswordEnabled: ctx.mode === 'self',
		}
	},
})
