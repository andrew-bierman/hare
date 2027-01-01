// Session, connect-token, landing, and sign-in config operations.
import { type Db, DEFAULT_MARKUP_BPS, type offeredModels, offeredModelsByKind } from '@hare/data'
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
import {
	agentMcpServerSecrets,
	agents,
	ledgerEntries,
	orgBilling,
	orgProviderKeys,
	reconcileRuns,
} from '@hare/data/schema'
import { apiV1ConnectToken, apiV1Me } from '@hare/definition'
import { chargeMicroUsd, exactCost } from '@hare/kit'
import { and, asc, eq, inArray, ne, notExists } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { z } from 'zod'
import { promoteSuccessor } from './members'
import { assertOrganizationScope, defineOperation, OperationError } from './operation'
import { readEmailSignInSettings } from './sign-in-settings'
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
	/** Shared orgs kept intact, and orgs retained because of append-only ledger history. */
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
	const models: PricedVoiceModel[] = []
	for (const row of rows) {
		const rawPrice = row.price
		if (!rawPrice) continue
		const price: Record<string, number> = {}
		let hasEntries = false
		for (const unit in rawPrice) {
			if (!Object.hasOwn(rawPrice, unit)) continue
			const markedUp = applyMarkup(rawPrice[unit], markupBps)
			// Assignment would trigger Object.prototype.__proto__ for a unit with that name.
			if (unit === '__proto__') {
				Object.defineProperty(price, unit, {
					value: markedUp,
					enumerable: true,
					writable: true,
					configurable: true,
				})
			} else {
				price[unit] = markedUp
			}
			hasEntries = true
		}
		if (hasEntries) models.push({ id: row.id, label: row.label, kind, price })
	}
	return models
}

export async function loadLandingData(options: {
	launched: boolean
	db: Db
}): Promise<LandingData> {
	if (!options.launched) return { launched: false }

	const markupBps = DEFAULT_MARKUP_BPS
	const { chat: chatRows, tts: ttsRows, stt: sttRows } = await offeredModelsByKind(options.db)

	const chat: PricedChatModel[] = []
	for (const row of chatRows) {
		const rawPrice = row.price
		if (!rawPrice || rawPrice.input === undefined || rawPrice.output === undefined) continue
		chat.push({
			id: row.id,
			label: row.label,
			kind: 'chat',
			price: {
				input: applyMarkup(rawPrice.input, markupBps),
				...(rawPrice.cachedInput !== undefined
					? { cachedInput: applyMarkup(rawPrice.cachedInput, markupBps) }
					: {}),
				output: applyMarkup(rawPrice.output, markupBps),
			},
		})
	}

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
				.where(
					and(
						eq(member.userId, ctx.principal.user.id),
						ctx.principal.scopedOrganizationId
							? eq(member.organizationId, ctx.principal.scopedOrganizationId)
							: undefined,
					),
				)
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
	summary:
		'Delete the signed-in account, cleaning up personal organizations and revoking credentials',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/me' },
	input: EmptyInput,
	output: DeleteAccountOutput,
	run: async (ctx) => {
		const userId = ctx.principal.user.id
		const memberships = await ctx.db
			.select({ organizationId: member.organizationId })
			.from(member)
			.where(eq(member.userId, userId))
			.orderBy(asc(member.createdAt))

		// Chats, files and schedules live in Durable Objects, which no database delete reaches. Destroy the
		// agents of every org only this user belongs to, first: a failure leaves the account to retry.
		const other = alias(member, 'other')
		const ownAgents = await ctx.db
			.select({ id: agents.id, orgId: agents.organizationId })
			.from(agents)
			.innerJoin(
				member,
				and(eq(member.organizationId, agents.organizationId), eq(member.userId, userId)),
			)
			.where(
				notExists(
					ctx.db
						.select({ id: other.id })
						.from(other)
						.where(and(eq(other.organizationId, agents.organizationId), ne(other.userId, userId))),
				),
			)
		for (const { id, orgId } of ownAgents) {
			await ctx.destroyAgentInstances?.({ orgId, agentId: id })
			await ctx.db.delete(agents).where(eq(agents.id, id))
		}

		// Everything commits or rolls back together, and each org statement tests the rows as they are inside
		// the batch, so an invite accepted, an owner leaving or a charge posted meanwhile cannot be missed.
		const statements = memberships.flatMap(({ organizationId: orgId }) => {
			const candidate = alias(member, 'candidate')
			const noMembers = notExists(
				ctx.db
					.select({ id: candidate.id })
					.from(candidate)
					.where(eq(candidate.organizationId, orgId)),
			)
			// The ledger FK has no cascade and ledger rows cannot be deleted, so an org with money history stays.
			const noLedger = notExists(
				ctx.db
					.select({ id: ledgerEntries.id })
					.from(ledgerEntries)
					.where(eq(ledgerEntries.organizationId, orgId)),
			)
			return [
				ctx.db
					.delete(member)
					.where(and(eq(member.organizationId, orgId), eq(member.userId, userId))),
				promoteSuccessor(ctx.db, orgId),
				// reconcile_runs also references the org without a cascade action.
				ctx.db
					.delete(reconcileRuns)
					.where(and(eq(reconcileRuns.organizationId, orgId), noMembers, noLedger)),
				ctx.db.delete(organization).where(and(eq(organization.id, orgId), noMembers, noLedger)),
				// A retained org nobody belongs to is suspended and loses its stored credentials, so schedules
				// left behind by the deleted user cannot keep spending.
				ctx.db
					.update(orgBilling)
					.set({ status: 'suspended' })
					.where(and(eq(orgBilling.organizationId, orgId), noMembers)),
				ctx.db
					.delete(orgProviderKeys)
					.where(and(eq(orgProviderKeys.organizationId, orgId), noMembers)),
				ctx.db
					.delete(agentMcpServerSecrets)
					.where(and(eq(agentMcpServerSecrets.organizationId, orgId), noMembers)),
			]
		})
		// Revoke every credential minted for this user before removing the user row. Removing the
		// rows invalidates session cookies and refresh tokens; bearer JWTs also stop resolving
		// because requireBearer checks the user row.
		const orgIds = memberships.map((m) => m.organizationId)
		const canBatchKeptCheck = orgIds.length > 0 && orgIds.length <= 90
		const kept = new Set<string>()
		if (canBatchKeptCheck) {
			const results = await ctx.db.batch([
				ctx.db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
				ctx.db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
				ctx.db.delete(oauthConsent).where(eq(oauthConsent.userId, userId)),
				ctx.db.delete(session).where(eq(session.userId, userId)),
				ctx.db.delete(account).where(eq(account.userId, userId)),
				...statements,
				ctx.db.delete(user).where(eq(user.id, userId)),
				ctx.db
					.select({ id: organization.id })
					.from(organization)
					.where(inArray(organization.id, orgIds)),
			])
			for (const row of results.at(-1) as Array<{ id: string }>) kept.add(row.id)
		} else {
			await ctx.db.batch([
				ctx.db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
				ctx.db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
				ctx.db.delete(oauthConsent).where(eq(oauthConsent.userId, userId)),
				ctx.db.delete(session).where(eq(session.userId, userId)),
				ctx.db.delete(account).where(eq(account.userId, userId)),
				...statements,
				ctx.db.delete(user).where(eq(user.id, userId)),
			])
			if (orgIds.length > 0) {
				const chunks: string[][] = []
				for (let i = 0; i < orgIds.length; i += 90) chunks.push(orgIds.slice(i, i + 90))
				const rows = await Promise.all(
					chunks.map((chunk) =>
						ctx.db
							.select({ id: organization.id })
							.from(organization)
							.where(inArray(organization.id, chunk)),
					),
				)
				for (const batch of rows) {
					for (const row of batch) kept.add(row.id)
				}
			}
		}
		const deletedOrganizations = orgIds.filter((id) => !kept.has(id))
		const retainedOrganizations = orgIds.filter((id) => kept.has(id))

		return { ok: true, deletedOrganizations, retainedOrganizations }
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
		const [row] = await ctx.db
			.select({ organizationId: agents.organizationId, role: member.role })
			.from(agents)
			.leftJoin(
				member,
				and(
					eq(member.organizationId, agents.organizationId),
					eq(member.userId, ctx.principal.user.id),
				),
			)
			.where(eq(agents.id, input.agentId))
			.limit(1)
		if (!row) throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
		if (
			ctx.principal.activeOrganizationId &&
			row.organizationId !== ctx.principal.activeOrganizationId
		) {
			throw new OperationError('NOT_FOUND', 'No such agent in this organization.')
		}
		const organizationId = row.organizationId
		assertOrganizationScope(ctx.principal, organizationId)
		if (!row.role) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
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
		const emailSignIn = await readEmailSignInSettings(ctx)
		return {
			...(ctx.signInConfig ?? {
				mode: ctx.mode ?? 'hosted',
				githubConfigured: false,
				appleConfigured: false,
				emailPasswordEnabled: ctx.mode === 'self',
			}),
			emailLinkEnabled: emailSignIn.enabled,
			emailLinkMinutes: emailSignIn.linkMinutes,
		}
	},
})
