// Deleting an account, and everything it leaves behind.
//
// An organization that other people belong to is theirs too: it keeps its agents, skills, files and keys, and
// if the leaver was its last owner the oldest admin, else the oldest member, becomes owner. Only the leaver's
// own threads with its agents go. An organization nobody else belongs to goes with the account. Its ledger is
// append-only and cannot be deleted, so an organization with billing history stays as an unnamed, suspended
// shell holding the ledger, the balance and the reconcile totals: amounts, dates, models and internal ids.
//
// The request is recorded in `account_deletions` before anything is deleted, so a deletion that stops halfway
// is finished by hare-web's hourly job (`finishAccountDeletions`). Recording it closes the account: they
// cannot sign in, use the API or start a turn there while it is pending.
//
// Threads live in Durable Objects, which no database statement reaches, so the order matters. Each step can be
// repeated, and the user row goes last.
//   1. List the leaver's threads in `agent_instances`, then leave the organizations others belong to.
//   2. List every thread of the remaining organizations' agents, then delete those agents. From here nothing
//      can open, resume or start one.
//   3. Destroy every listed instance. A failure stops here; the list still holds what is left for a retry, and
//      the hourly cron destroys those whose agent is gone.
//   4. In one transaction, delete the user if all of that still holds, and then, if the user is gone, delete
//      their organizations or reduce them to their ledger. If it no longer holds, because another tab made an
//      agent or someone joined meanwhile, start again.
//   5. Ask Apple to revoke the person's Sign in with Apple tokens. Last, so that a refusal or an outage there
//      can neither stop the deletion nor cut off an account that is still here. The answer says if it failed,
//      and the job tries again. The tokens wait in `account_deletions` until Apple confirms or the last quick try.
//      Hare's GitHub grant is ended the same way, with the same limits.
import {
	claimAccountDeletion,
	completeAccountDeletion,
	type Db,
	deferAccountDeletion,
	dueAccountDeletions,
	failedAccountDeletions,
	keepPendingAccess,
	listedInstances,
	listForDestruction,
	noteDeletionStep,
	organizationThreads,
	pendingAccess,
	postponeAccountDeletion,
	recordAccountDeletion,
	retryTransient,
	userThreads,
	describeError,
} from '@hare/data'
import {
	invitation,
	member,
	organization,
	session,
	user,
	verification,
} from '@hare/data/auth-schema'
import {
	accountDeletions,
	agentInstances,
	agentMcpServerSecrets,
	agents,
	agentWebhookEndpoints,
	contentReports,
	ledgerEntries,
	orgBilling,
	orgProviderKeys,
	reconcileRuns,
} from '@hare/data/schema'
import { ACCOUNT_CLOSING_MESSAGE } from '@hare/kit/browser'
import { and, eq, exists, gt, inArray, isNotNull, ne, not, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { z } from 'zod'
import { appleAccessOf, endAppleAccess } from './delete-account-apple'
import { endGithubGrants, githubGrantsOf } from './delete-account-github'
import { promoteSuccessor } from './members'
import { defineOperation, type OperationDeps, OperationError } from './operation'

export const DeleteAccountOutput = z.object({
	ok: z.literal(true),
	/** Organizations deleted with the account. */
	deletedOrganizations: z.array(z.string()),
	/** Organizations with other members, and those reduced to their append-only ledger. */
	retainedOrganizations: z.array(z.string()),
	/** They used Sign in with Apple, and Apple did not confirm that Hare's access has ended. */
	appleAccessRemains: z.boolean(),
})

/** Deletions one run of the job takes on. */
const DELETIONS_PER_RUN = 3
const HOUR_MS = 60 * 60 * 1000
/** Keeps a wait of whole hours from missing the hourly run it is meant for by a few seconds. */
const CRON_SLACK_MS = 5 * 60 * 1000
/** Before the job picks up a request that failed, so that the person can finish it first. */
const AFTER_REQUEST_MS = 15 * 60 * 1000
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

/**
 * Slugs are unique and anyone may pick one, so one that could be guessed could be taken first, and the
 * deletion would then fail every time.
 */
const unguessableSlug = (prefix: 'deleted' | 'left') =>
	sql<string>`${`${prefix}-`} || lower(hex(randomblob(16)))`

/**
 * A personal organization is named after its owner, and its slug holds their user id. One that others stay
 * in keeps neither.
 */
function forgetPersonalName(db: Db, userId: string) {
	const other = alias(member, 'other')
	return db
		.update(organization)
		.set({ name: 'Shared organization', slug: unguessableSlug('left') })
		.where(
			and(
				sql`instr(${organization.slug}, ${`personal-${userId.toLowerCase()}`}) = 1`,
				exists(
					db
						.select({ id: other.id })
						.from(other)
						.where(and(eq(other.organizationId, organization.id), ne(other.userId, userId))),
				),
			),
		)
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
				slug: unguessableSlug('deleted'),
				logo: null,
				metadata: null,
			})
			.where(and(eq(organization.id, organizationId), noMembers)),
	]
}

/** Step 3. */
async function destroyListed(
	ctx: OperationDeps,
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
		throw new OperationError('CONFLICT', ACCOUNT_CLOSING_MESSAGE)
	}
}

const nowOf = (ctx: OperationDeps) => new Date(ctx.now?.() ?? Date.now())

/** Where a deletion failed and the kind of error. The message of a database error can carry data. */
const failureOf = (error: unknown) =>
	error instanceof OperationError
		? error.status
		: describeError(error)
				.map(({ name, message }) => [name, ...(message.match(/SQLITE_\w+/) ?? [])].join(' '))
				.join(' < ')

/** Steps 1 to 4 for a user row that is still there. */
async function deleteUserRow(ctx: OperationDeps, of: { userId: string; email: string }) {
	const { db } = ctx
	const { userId, email } = of
	const note = (step: Parameters<typeof noteDeletionStep>[1]['step']) =>
		noteDeletionStep(db, { userId, step, now: nowOf(ctx) })

	// Pending sign-in links and OAuth codes hold the email or user id in a JSON value.
	const mentions = (text: string) => sql`instr(lower(${verification.value}), ${`"${text}"`}) > 0`
	const organizationIds = new Set<string>()
	for (let round = 1, deleted = false; !deleted; round++) {
		if (round > MAX_ROUNDS) throw new OperationError('CONFLICT', ACCOUNT_CLOSING_MESSAGE)
		for (const id of await leaveSharedOrganizations(db, userId)) organizationIds.add(id)
		await note('left_organizations')
		const closing = await organizationsOf(db, userId)
		for (const organizationId of closing) await deleteAgents(db, { organizationId, userId })
		await note('deleted_agents')
		await destroyListed(ctx, { userId, organizationIds: [...organizationIds, ...closing] })
		await note('destroyed_instances')
		const appleAccess = await retryTransient(() => appleAccessOf(db, userId)).catch(
			(error: unknown) => {
				// Their agents are gone already, so go on, and have them end whatever access there is.
				console.error('Could not read Apple access', JSON.stringify(describeError(error)))
				return [
					{ provider: 'apple' as const, appleId: '', client: 'app' as const, refreshToken: null },
				]
			},
		)
		// A failure here stops the run: going on would read as GitHub having confirmed.
		const githubGrants = await retryTransient(() => githubGrantsOf(db, userId))
		// Kept before the user row goes, and the tokens with it.
		await keepPendingAccess(db, { userId, pendingAccess: [...appleAccess, ...githubGrants] })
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
			forgetPersonalName(db, userId),
			// Takes with it their sessions, sign-in accounts, OAuth grants, memberships, push devices,
			// preferences, the invitations they sent and the webhooks that deliver to them.
			db.delete(user).where(and(eq(user.id, userId), isTakenApart(db, { userId, closing }))),
			...closing.flatMap((organizationId) => closeOrganization(db, organizationId)),
			db
				.update(accountDeletions)
				.set({ step: 'account_deleted' })
				.where(
					and(
						eq(accountDeletions.userId, userId),
						notExists(db.select({ id: user.id }).from(user).where(eq(user.id, userId))),
					),
				),
		])
		for (const id of closing) organizationIds.add(id)
		// Read back rather than counted: a second request may have deleted the user first.
		deleted =
			(await db.select({ id: user.id }).from(user).where(eq(user.id, userId)).limit(1)).length === 0
	}
	return [...organizationIds]
}

/** All that is left of a deletion this run holds, from wherever an earlier one stopped. */
async function runDeletion(ctx: OperationDeps, userId: string) {
	const { db } = ctx
	const [row] = await db
		.select({ email: user.email })
		.from(user)
		.where(eq(user.id, userId))
		.limit(1)
	let ids: string[] = []
	if (row) ids = await deleteUserRow(ctx, { userId, email: row.email.toLowerCase() })
	else await destroyListed(ctx, { userId, organizationIds: [] })

	const apple = await endAppleAccess(ctx, userId)
	const githubEnded = await endGithubGrants(ctx, userId)
	// One provider confirmed and one did not: only the other is asked again, or reported.
	if (apple.revoked !== githubEnded) {
		const left = apple.revoked ? 'github' : 'apple'
		const pending = await pendingAccess(db, userId)
		await keepPendingAccess(db, {
			userId,
			pendingAccess: pending.filter(({ provider }) => provider === left),
		})
	}
	const kept = new Set<string>()
	for (let i = 0; i < ids.length; i += ID_CHUNK) {
		const rows = await db
			.select({ id: organization.id })
			.from(organization)
			.where(inArray(organization.id, ids.slice(i, i + ID_CHUNK)))
		for (const { id } of rows) kept.add(id)
	}
	return {
		/** Set while a provider is still to be asked again. */
		unconfirmed: !apple.revoked
			? 'Apple did not confirm'
			: !githubEnded
				? 'GitHub did not confirm'
				: undefined,
		output: {
			ok: true as const,
			deletedOrganizations: ids.filter((id) => !kept.has(id)),
			retainedOrganizations: ids.filter((id) => kept.has(id)),
			appleAccessRemains: apple.remains,
		},
	}
}

/** Runs a claimed deletion, then removes it from the list or puts it back until `retryAt`. */
async function runClaimed(ctx: OperationDeps, of: { userId: string; retryAt: () => Date }) {
	const { db } = ctx
	const { userId, retryAt } = of
	const postpone = (error: string) =>
		postponeAccountDeletion(db, { userId, error, nextAttemptAt: retryAt() })
	let result: Awaited<ReturnType<typeof runDeletion>>
	try {
		result = await runDeletion(ctx, userId)
	} catch (error) {
		await postpone(failureOf(error)).catch((failed: unknown) =>
			// The claim lapses by itself, and the job takes it up then.
			console.error('Could not put an account deletion back', failureOf(failed)),
		)
		throw error
	}
	try {
		if (result.unconfirmed) await postpone(result.unconfirmed)
		else await completeAccountDeletion(db, userId)
	} catch (error) {
		// The account is gone: the job finds nothing left to do and removes the row.
		console.error('Could not close an account deletion', failureOf(error))
	}
	return result.output
}

/** hare-web's hourly job: finishes recorded deletions, waiting longer after each failure. */
export async function finishAccountDeletions(ctx: OperationDeps) {
	const { db } = ctx
	const now = nowOf(ctx)
	for (const userId of await dueAccountDeletions(db, { now, limit: DELETIONS_PER_RUN })) {
		const claimed = await claimAccountDeletion(db, { userId, now, byJob: true })
		if (!claimed) continue
		const wait = Math.min(2 ** (claimed.attempts - 1), 24) * HOUR_MS - CRON_SLACK_MS
		const retryAt = new Date(now.getTime() + wait)
		try {
			await deferAccountDeletion(db, { userId, nextAttemptAt: retryAt })
			await runClaimed(ctx, { userId, retryAt: () => retryAt })
		} catch (error) {
			console.error('Could not finish an account deletion', userId, failureOf(error))
		}
	}
	const failed = await failedAccountDeletions(db, now)
	if (failed.length > 0)
		console.error('Account deletions that need a person to look', JSON.stringify(failed))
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
		await recordAccountDeletion(db, userId)
		// Recorded, so it will happen, and the account is closed: from here every failure says so.
		try {
			if (!(await claimAccountDeletion(db, { userId, now: nowOf(ctx), byJob: false })))
				throw new Error('another run holds this deletion')
			const deleting = runClaimed(ctx, {
				userId,
				retryAt: () => new Date(nowOf(ctx).getTime() + AFTER_REQUEST_MS),
			})
			// Goes on if the person closes the page.
			ctx.background?.(deleting.catch(() => {}))
			return await deleting
		} catch (error) {
			console.error('Account deletion stopped', failureOf(error))
			throw new OperationError('CONFLICT', ACCOUNT_CLOSING_MESSAGE)
		}
	},
})
