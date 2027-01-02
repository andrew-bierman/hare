// Deleting an account, and everything it leaves behind.
//
// An organization that other people belong to is theirs too: it keeps its agents, skills, files and keys, and
// if the leaver was its last owner the oldest admin, else the oldest member, becomes owner. Only the leaver's
// own threads with its agents go. An organization nobody else belongs to goes with the account. Its ledger is
// append-only and cannot be deleted, so an organization with billing history stays as an unnamed, suspended
// shell holding the ledger, the balance and the reconcile totals: amounts, dates, models and internal ids.
//
// Threads live in Durable Objects, which no database statement reaches, so the order matters. Each step can be
// repeated, and the user row goes last: whatever fails, the person can still sign in and delete again.
//   1. List the leaver's threads in `agent_instances`, then leave the organizations others belong to.
//   2. List every thread of the remaining organizations' agents, then delete those agents. From here nothing
//      can open, resume or start one.
//   3. Destroy every listed instance. A failure stops here; the list still holds what is left for a retry, and
//      the hourly cron destroys those whose agent is gone.
//   4. In one transaction, delete the user if all of that still holds, and then, if the user is gone, delete
//      their organizations or reduce them to their ledger. If it no longer holds, because another tab made an
//      agent or someone joined meanwhile, start again.
//   5. Ask Apple to revoke the person's Sign in with Apple tokens. Last, so that a refusal or an outage there
//      can neither stop the deletion nor cut off an account that is still here. The answer says if it failed.
import {
	type Db,
	listedInstances,
	listForDestruction,
	organizationThreads,
	retryTransient,
	userThreads,
	describeError,
} from '@hare/data'
import {
	account,
	invitation,
	member,
	organization,
	session,
	user,
	verification,
} from '@hare/data/auth-schema'
import {
	agentInstances,
	agentMcpServerSecrets,
	agents,
	agentWebhookEndpoints,
	appleTokens,
	contentReports,
	ledgerEntries,
	orgBilling,
	orgProviderKeys,
	reconcileRuns,
} from '@hare/data/schema'
import { and, eq, exists, gt, inArray, isNotNull, ne, not, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { z } from 'zod'
import { promoteSuccessor } from './members'
import {
	type AppleToken,
	defineOperation,
	type OperationContext,
	OperationError,
} from './operation'

export const DeleteAccountOutput = z.object({
	ok: z.literal(true),
	/** Organizations deleted with the account. */
	deletedOrganizations: z.array(z.string()),
	/** Organizations with other members, and those reduced to their append-only ledger. */
	retainedOrganizations: z.array(z.string()),
	/** They used Sign in with Apple, and Apple did not confirm that Hare's access has ended. */
	appleAccessRemains: z.boolean(),
})

const INCOMPLETE =
	'Some of your data could not be deleted yet, so your account is still here. Try again to finish.'
/** D1 caps bound parameters at 100 per statement. */
const ID_CHUNK = 90
/** Instances destroyed per call to hare-agents. */
const DESTROY_CHUNK = 100
/** How often to start again for someone who keeps adding things. */
const MAX_ROUNDS = 5

const organizationsOf = async (db: Db, userId: string) =>
	(
		await db
			.select({ id: member.organizationId })
			.from(member)
			.where(eq(member.userId, userId))
			.orderBy(member.createdAt)
	).map((row) => row.id)

/** Leaves every organization that has another member. The rest, which only this user belongs to, stay. */
async function leaveSharedOrganizations(db: Db, userId: string) {
	await listForDestruction(db, await userThreads(db, userId))
	const organizationIds = await organizationsOf(db, userId)
	for (const organizationId of organizationIds) {
		const other = alias(member, 'other')
		// Tested inside the statement: when the last two members leave at once, the second one stays, and the
		// organization then goes with their account.
		const hasOthers = exists(
			db
				.select({ id: other.id })
				.from(other)
				.where(and(eq(other.organizationId, organizationId), ne(other.userId, userId))),
		)
		await db.batch([
			// Events for this member would bring their thread back.
			db
				.delete(agentWebhookEndpoints)
				.where(
					and(
						eq(agentWebhookEndpoints.organizationId, organizationId),
						eq(agentWebhookEndpoints.targetUserId, userId),
						hasOthers,
					),
				),
			db
				.delete(member)
				.where(
					and(eq(member.organizationId, organizationId), eq(member.userId, userId), hasOthers),
				),
			promoteSuccessor(db, organizationId),
		])
	}
	return organizationIds
}

/** Deletes the agents, and the open invitations, of an organization only this user belongs to. */
async function deleteAgents(db: Db, options: { organizationId: string; userId: string }) {
	const { organizationId, userId } = options
	const other = alias(member, 'other')
	const isSole = notExists(
		db
			.select({ id: other.id })
			.from(other)
			.where(and(eq(other.organizationId, organizationId), ne(other.userId, userId))),
	)
	// Nobody may join while it is being taken apart.
	await db.delete(invitation).where(and(eq(invitation.organizationId, organizationId), isSole))
	const rows = await db
		.select({ id: agents.id })
		.from(agents)
		.where(eq(agents.organizationId, organizationId))
	if (rows.length === 0) return
	await listForDestruction(db, await organizationThreads(db, { organizationId }))
	for (let i = 0; i < rows.length; i += ID_CHUNK) {
		const ids = rows.slice(i, i + ID_CHUNK).map((row) => row.id)
		await db.delete(agents).where(and(inArray(agents.id, ids), isSole))
	}
}

/**
 * Whether everything is taken apart, tested inside the statement that deletes the user: no agent in any of
 * their organizations, nobody else in them, none besides `closing`, and no instance still listed.
 */
function isTakenApart(db: Db, options: { userId: string; closing: readonly string[] }) {
	const { userId, closing } = options
	const other = alias(member, 'other')
	const own = alias(member, 'own')
	const ownIds = db.select({ id: own.organizationId }).from(own).where(eq(own.userId, userId))
	// One parameter, however many there are.
	const isClosing = sql`${own.organizationId} in (select value from json_each(${JSON.stringify(closing)}))`
	return and(
		notExists(
			db.select({ id: agents.id }).from(agents).where(inArray(agents.organizationId, ownIds)),
		),
		notExists(
			db
				.select({ name: agentInstances.name })
				.from(agentInstances)
				.where(
					or(eq(agentInstances.userId, userId), inArray(agentInstances.organizationId, ownIds)),
				),
		),
		notExists(
			db
				.select({ id: other.id })
				.from(other)
				.where(and(inArray(other.organizationId, ownIds), ne(other.userId, userId))),
		),
		notExists(
			db
				.select({ id: own.id })
				.from(own)
				.where(and(eq(own.userId, userId), not(isClosing))),
		),
	)
}

/**
 * Step 4 for one organization, after the user's own statement. Each tests that nobody is left in it, so none
 * does anything while the user is still there.
 */
function closeOrganization(db: Db, organizationId: string) {
	const candidate = alias(member, 'candidate')
	const noMembers = notExists(
		db
			.select({ id: candidate.id })
			.from(candidate)
			.where(eq(candidate.organizationId, organizationId)),
	)
	const noLedger = notExists(
		db
			.select({ id: ledgerEntries.id })
			.from(ledgerEntries)
			.where(eq(ledgerEntries.organizationId, organizationId)),
	)
	return [
		// reconcile_runs references the organization without a cascade.
		db
			.delete(reconcileRuns)
			.where(and(eq(reconcileRuns.organizationId, organizationId), noMembers, noLedger)),
		db.delete(organization).where(and(eq(organization.id, organizationId), noMembers, noLedger)),
		// What follows only finds rows when the ledger kept the organization.
		db
			.delete(orgProviderKeys)
			.where(and(eq(orgProviderKeys.organizationId, organizationId), noMembers)),
		db
			.delete(agentMcpServerSecrets)
			.where(and(eq(agentMcpServerSecrets.organizationId, organizationId), noMembers)),
		db
			.delete(contentReports)
			.where(and(eq(contentReports.organizationId, organizationId), noMembers)),
		db.delete(invitation).where(and(eq(invitation.organizationId, organizationId), noMembers)),
		db
			.update(orgBilling)
			.set({ status: 'suspended', timezone: 'UTC', dailyCapMicroUsd: null })
			.where(and(eq(orgBilling.organizationId, organizationId), noMembers)),
		db
			.update(organization)
			.set({
				name: 'Deleted organization',
				slug: `deleted-${organizationId}`,
				logo: null,
				metadata: null,
			})
			.where(and(eq(organization.id, organizationId), noMembers)),
	]
}

/**
 * Each way this person let Hare into an Apple Account, read before the rows go. Without a token only they can
 * end it. Empty when they never used Sign in with Apple.
 */
async function appleAccessOf(db: Db, userId: string) {
	const [linked, rows] = await Promise.all([
		db
			.select({ appleId: account.accountId, refreshToken: account.refreshToken })
			.from(account)
			.where(and(eq(account.userId, userId), eq(account.providerId, 'apple'))),
		db
			.select({
				appleId: appleTokens.appleId,
				client: appleTokens.client,
				refreshToken: appleTokens.refreshToken,
			})
			.from(appleTokens)
			.where(eq(appleTokens.userId, userId)),
	])
	return [
		...rows,
		...linked.flatMap(({ appleId, refreshToken }) =>
			// A sign-in that left nothing at all is one from before the app's were recorded.
			refreshToken || !rows.some((row) => row.appleId === appleId)
				? [{ client: 'web' as const, refreshToken }]
				: [],
		),
	].map(({ client, refreshToken }) => ({ client, refreshToken }))
}

/** Step 5. True when Apple confirmed that all of it has ended. */
async function endAppleAccess(
	ctx: OperationContext,
	access: Awaited<ReturnType<typeof appleAccessOf>>,
): Promise<boolean> {
	const tokens: AppleToken[] = access.flatMap(({ client, refreshToken }) =>
		refreshToken ? [{ client, refreshToken }] : [],
	)
	if (tokens.length === 0) return access.length === 0
	if (!ctx.revokeAppleTokens) return false
	try {
		const revoking = ctx.revokeAppleTokens(tokens)
		// The tokens are gone from the database by now: finish even if the person closes the page.
		ctx.background?.(revoking)
		return (await revoking) && tokens.length === access.length
	} catch (error) {
		console.error('Revoking Apple tokens failed', error)
		return false
	}
}

/** Step 3. */
async function destroyListed(
	ctx: OperationContext,
	of: { userId: string; organizationIds: string[] },
) {
	const names = await listedInstances(ctx.db, of)
	if (names.length === 0) return
	if (!ctx.destroyInstances) throw new Error('destroyInstances dependency is not configured.')
	try {
		for (let i = 0; i < names.length; i += DESTROY_CHUNK)
			await ctx.destroyInstances({ names: names.slice(i, i + DESTROY_CHUNK) })
	} catch (error) {
		console.error('Account deletion could not destroy every agent instance', error)
		throw new OperationError('CONFLICT', INCOMPLETE)
	}
}

export const deleteAccountOp = defineOperation({
	name: 'deleteAccount',
	summary:
		'Delete the signed-in account with its chats, and the organizations nobody else belongs to; only billing records are kept',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/me' },
	input: z.void().or(z.undefined()),
	output: DeleteAccountOutput,
	run: async (ctx) => {
		const { db } = ctx
		const userId = ctx.principal.user.id
		// Whoever asks, while an administrator's session for this account lasts.
		const [impersonation] = await db
			.select({ id: session.id })
			.from(session)
			.where(
				and(
					eq(session.userId, userId),
					isNotNull(session.impersonatedBy),
					gt(session.expiresAt, new Date()),
				),
			)
			.limit(1)
		if (impersonation)
			throw new OperationError(
				'FORBIDDEN',
				'An administrator is signed in as this account, so it cannot be deleted now. Try again later.',
			)
		const [row] = await db
			.select({ email: user.email })
			.from(user)
			.where(eq(user.id, userId))
			.limit(1)
		const email = (row?.email ?? ctx.principal.user.email).toLowerCase()

		// Pending sign-in links and OAuth codes hold the email or user id in a JSON value.
		const mentions = (text: string) => sql`instr(lower(${verification.value}), ${`"${text}"`}) > 0`
		let appleAccess: Awaited<ReturnType<typeof appleAccessOf>> = []
		const organizationIds = new Set<string>()
		for (let round = 1, deleted = false; !deleted; round++) {
			if (round > MAX_ROUNDS) throw new OperationError('CONFLICT', INCOMPLETE)
			for (const id of await leaveSharedOrganizations(db, userId)) organizationIds.add(id)
			const closing = await organizationsOf(db, userId)
			for (const organizationId of closing) await deleteAgents(db, { organizationId, userId })
			await destroyListed(ctx, { userId, organizationIds: [...organizationIds, ...closing] })
			appleAccess = await retryTransient(() => appleAccessOf(db, userId)).catch(
				(error: unknown) => {
					// Their agents are gone already, so go on, and have them end whatever access there is.
					console.error('Could not read Apple access', JSON.stringify(describeError(error)))
					return [{ client: 'app' as const, refreshToken: null }]
				},
			)
			await db.batch([
				db
					.delete(verification)
					.where(
						or(
							eq(sql`lower(${verification.identifier})`, email),
							mentions(email),
							mentions(userId.toLowerCase()),
						),
					),
				// In organizations that stay: invitations to this person, and what they wrote in message reports.
				db.delete(invitation).where(eq(sql`lower(${invitation.email})`, email)),
				db.delete(contentReports).where(eq(contentReports.reporterId, userId)),
				// Takes with it their sessions, sign-in accounts, OAuth grants, memberships, push devices,
				// preferences, the invitations they sent and the webhooks that deliver to them.
				db.delete(user).where(and(eq(user.id, userId), isTakenApart(db, { userId, closing }))),
				...closing.flatMap((organizationId) => closeOrganization(db, organizationId)),
			])
			for (const id of closing) organizationIds.add(id)
			// Read back rather than counted: a second request may have deleted the user first.
			deleted =
				(await db.select({ id: user.id }).from(user).where(eq(user.id, userId)).limit(1)).length ===
				0
		}

		const ids = [...organizationIds]
		const kept = new Set<string>()
		for (let i = 0; i < ids.length; i += ID_CHUNK) {
			const rows = await db
				.select({ id: organization.id })
				.from(organization)
				.where(inArray(organization.id, ids.slice(i, i + ID_CHUNK)))
			for (const { id } of rows) kept.add(id)
		}
		return {
			ok: true as const,
			deletedOrganizations: ids.filter((id) => !kept.has(id)),
			retainedOrganizations: ids.filter((id) => kept.has(id)),
			appleAccessRemains: !(await endAppleAccess(ctx, appleAccess)),
		}
	},
})
