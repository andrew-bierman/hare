// Session, connect-token, landing, and sign-in config operations.
import { type Db, DEFAULT_MARKUP_BPS, offeredModels, suspend } from '@hare/data'
import {
	account,
	member,
	oauthAccessToken,
	oauthConsent,
	oauthRefreshToken,
	organization,
	session,
	user,
} from '@hare/data/auth-schema'
import { agents, ledgerEntries, reconcileRuns } from '@hare/data/schema'
import { apiV1ConnectToken, apiV1Me } from '@hare/definition'
import { chargeMicroUsd, exactCost } from '@hare/kit'
import { and, asc, eq, ne } from 'drizzle-orm'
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

export const DeleteAccountOutput = z.object({
	ok: z.literal(true),
	/** Sole-member organizations deleted with the account. */
	deletedOrganizations: z.array(z.string()),
	/** Shared organizations kept for their other members, and ledger organizations retained for history. */
	retainedOrganizations: z.array(z.string()),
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

export const deleteAccountOp = defineOperation({
	name: 'deleteAccount',
	summary: 'Delete the signed-in account and revoke its sessions and OAuth credentials',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/me' },
	input: EmptyInput,
	output: DeleteAccountOutput,
	run: async (ctx) => {
		const userId = ctx.principal.user.id
		const memberships = await ctx.db
			.select({
				organizationId: member.organizationId,
				role: member.role,
				createdAt: member.createdAt,
			})
			.from(member)
			.where(eq(member.userId, userId))
			.orderBy(asc(member.createdAt))

		const deletedOrganizations: string[] = []
		const retainedOrganizations: string[] = []

		for (const membership of memberships) {
			const orgId = membership.organizationId
			const [ledger] = await ctx.db
				.select({ id: ledgerEntries.id })
				.from(ledgerEntries)
				.where(eq(ledgerEntries.organizationId, orgId))
				.limit(1)
			const otherMembers = await ctx.db
				.select({
					id: member.id,
					role: member.role,
					createdAt: member.createdAt,
				})
				.from(member)
				.where(and(eq(member.organizationId, orgId), ne(member.userId, userId)))
				.orderBy(asc(member.createdAt))

			if (otherMembers.length > 0) {
				// Shared org: leave the org for its remaining members. If the departing user was the
				// last owner, hand ownership to the oldest admin (or oldest member) first.
				retainedOrganizations.push(orgId)
				if (membership.role === 'owner' && !otherMembers.some((m) => m.role === 'owner')) {
					const successor = otherMembers.find((m) => m.role === 'admin') ?? otherMembers[0]
					if (successor) {
						await ctx.db
							.update(member)
							.set({ role: 'owner' })
							.where(eq(member.id, successor.id))
					}
				}
				await ctx.db
					.delete(member)
					.where(and(eq(member.organizationId, orgId), eq(member.userId, userId)))
				continue
			}

			// Sole-member org with ledger history: keep the append-only ledger and org, and suspend
			// the org (never hard-delete an org with money history).
			if (ledger) {
				retainedOrganizations.push(orgId)
				await suspend(ctx.db, { orgId, suspended: true })
				await ctx.db
					.delete(member)
					.where(and(eq(member.organizationId, orgId), eq(member.userId, userId)))
				continue
			}

			// reconcile_runs references the org without a cascade action.
			await ctx.db.delete(reconcileRuns).where(eq(reconcileRuns.organizationId, orgId))
			await ctx.db.delete(organization).where(eq(organization.id, orgId))
			deletedOrganizations.push(orgId)
		}

		// Revoke tokens and sessions before deleting the user row. Deleting rows invalidates session
		// cookies, refresh tokens and OAuth consents; bearer JWTs also stop resolving because
		// requireBearer checks the user row.
		await ctx.db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId))
		await ctx.db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId))
		await ctx.db.delete(oauthConsent).where(eq(oauthConsent.userId, userId))
		await ctx.db.delete(session).where(eq(session.userId, userId))
		await ctx.db.delete(account).where(eq(account.userId, userId))
		await ctx.db.delete(user).where(eq(user.id, userId))

		return { ok: true as const, deletedOrganizations, retainedOrganizations }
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
