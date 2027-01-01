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
//   3. Destroy every listed instance. A failure stops here; the list still holds what is left.
//   4. Delete the organizations, or reduce them to their ledger, and the user, in one transaction.
import {
	type Db,
	listedInstances,
	listForDestruction,
	organizationThreads,
	userThreads,
} from '@hare/data'
import {
	account,
	invitation,
	member,
	oauthAccessToken,
	oauthConsent,
	oauthRefreshToken,
	organization,
	session,
	user,
	verification,
} from '@hare/data/auth-schema'
import {
	agentMcpServerSecrets,
	agents,
	agentWebhookEndpoints,
	contentReports,
	ledgerEntries,
	orgBilling,
	orgProviderKeys,
	reconcileRuns,
} from '@hare/data/schema'
import { and, eq, exists, inArray, ne, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { z } from 'zod'
import { promoteSuccessor } from './members'
import { defineOperation, OperationError } from './operation'

export const DeleteAccountOutput = z.object({
	ok: z.literal(true),
	/** Organizations deleted with the account. */
	deletedOrganizations: z.array(z.string()),
	/** Organizations with other members, and those reduced to their append-only ledger. */
	retainedOrganizations: z.array(z.string()),
})

const INCOMPLETE =
	'Some of your data could not be deleted yet, so your account is still here. Try again to finish.'
/** D1 caps bound parameters at 100 per statement. */
const ID_CHUNK = 90
/** Instances destroyed per call to hare-agents. */
const DESTROY_CHUNK = 100
/** Rounds of steps 1 and 2: another tab may still be creating agents, or an invite being accepted. */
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

async function hasUnfinishedOrganization(db: Db, userId: string) {
	const other = alias(member, 'other')
	const [row] = await db
		.select({ id: member.id })
		.from(member)
		.where(
			and(
				eq(member.userId, userId),
				or(
					exists(
						db
							.select({ id: agents.id })
							.from(agents)
							.where(eq(agents.organizationId, member.organizationId)),
					),
					exists(
						db
							.select({ id: other.id })
							.from(other)
							.where(
								and(eq(other.organizationId, member.organizationId), ne(other.userId, userId)),
							),
					),
				),
			),
		)
		.limit(1)
	return Boolean(row)
}

/** Step 4 for one organization. Every statement tests that nobody is left in it once the leaver has gone. */
function closeOrganization(db: Db, options: { organizationId: string; userId: string }) {
	const { organizationId, userId } = options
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
		db
			.delete(member)
			.where(and(eq(member.organizationId, organizationId), eq(member.userId, userId))),
		promoteSuccessor(db, organizationId),
		// reconcile_runs references the organization without a cascade.
		db
			.delete(reconcileRuns)
			.where(and(eq(reconcileRuns.organizationId, organizationId), noMembers, noLedger)),
		db.delete(organization).where(and(eq(organization.id, organizationId), noMembers, noLedger)),
		// What follows only finds rows when the ledger kept the organization.
		db.delete(agents).where(and(eq(agents.organizationId, organizationId), noMembers)),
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
		const [row] = await db
			.select({ email: user.email })
			.from(user)
			.where(eq(user.id, userId))
			.limit(1)
		const email = (row?.email ?? ctx.principal.user.email).toLowerCase()

		const organizationIds = new Set<string>()
		let round = 0
		do {
			if (round++ >= MAX_ROUNDS) throw new OperationError('CONFLICT', INCOMPLETE)
			for (const id of await leaveSharedOrganizations(db, userId)) organizationIds.add(id)
			for (const organizationId of await organizationsOf(db, userId))
				await deleteAgents(db, { organizationId, userId })
		} while (await hasUnfinishedOrganization(db, userId))

		const own = await organizationsOf(db, userId)
		const names = await listedInstances(db, { userId, organizationIds: own })
		if (names.length > 0) {
			if (!ctx.destroyInstances) throw new Error('destroyInstances dependency is not configured.')
			try {
				for (let i = 0; i < names.length; i += DESTROY_CHUNK)
					await ctx.destroyInstances({ names: names.slice(i, i + DESTROY_CHUNK) })
			} catch (error) {
				console.error('Account deletion could not destroy every agent instance', error)
				throw new OperationError('CONFLICT', INCOMPLETE)
			}
		}

		// Pending sign-in links and OAuth codes hold the email or user id in a JSON value.
		const mentions = (text: string) => sql`instr(lower(${verification.value}), ${`"${text}"`}) > 0`
		await db.batch([
			// Every credential minted for this user. Bearer JWTs stop resolving with the user row.
			db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
			db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
			db.delete(oauthConsent).where(eq(oauthConsent.userId, userId)),
			db.delete(session).where(eq(session.userId, userId)),
			db.delete(account).where(eq(account.userId, userId)),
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
			...own.flatMap((organizationId) => closeOrganization(db, { organizationId, userId })),
			// Push devices, browser subscriptions, notification preferences and OAuth clients cascade.
			db.delete(user).where(eq(user.id, userId)),
		])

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
		}
	},
})
