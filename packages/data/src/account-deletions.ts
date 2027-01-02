// The `account_deletions` list: deletions a person asked for that are not finished yet.
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { account, member, oauthAccessToken, oauthRefreshToken, session, user } from './auth-schema'
import type { Db } from './index'
import { accountDeletions, type PendingAccess } from './schema'
import { describeError } from './transient'

/** Longer than a cron run can last, so a claim cannot lapse under a run that is still going. */
const LEASE_MS = 20 * 60 * 1000
/** After this many tries it is marked failed and reported, and the job goes on once a day. */
export const MAX_DELETION_ATTEMPTS = 10

const unclaimed = (now: Date) =>
	or(isNull(accountDeletions.claimedUntil), lte(accountDeletions.claimedUntil, now))

/**
 * Records the person's request, which closes the account: their sessions and API tokens end with it, and the
 * checks below refuse them from then on. Asking again starts the job's count over.
 */
export async function recordAccountDeletion(db: Db, userId: string) {
	await db.batch([
		db
			.insert(accountDeletions)
			.values({ userId })
			.onConflictDoUpdate({
				target: accountDeletions.userId,
				set: { attempts: 0, failedAt: null },
			}),
		db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId)),
		db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
		db.delete(session).where(eq(session.userId, userId)),
	])
}

/**
 * Runs a query that looks at `account_deletions` too. Only a record that was read closes an account: when the
 * lookup itself fails, `without` answers as before there was such a table, so nobody else is locked out.
 */
export async function lookingForDeletion<T>(
	withRecord: () => Promise<T>,
	without: () => Promise<T>,
): Promise<T> {
	try {
		return await withRecord()
	} catch (error) {
		console.error(
			'Could not check for a pending account deletion',
			JSON.stringify(describeError(error)),
		)
		return without()
	}
}

export const isAccountClosing = (db: Db, userId: string) =>
	lookingForDeletion(
		async () => {
			const rows = await db
				.select({ userId: accountDeletions.userId })
				.from(accountDeletions)
				.where(eq(accountDeletions.userId, userId))
				.limit(1)
			return rows.length > 0
		},
		async () => false,
	)

export const isEmailClosing = (db: Db, email: string) =>
	lookingForDeletion(
		async () => {
			const rows = await db
				.select({ userId: user.id })
				.from(user)
				.innerJoin(accountDeletions, eq(accountDeletions.userId, user.id))
				.where(eq(user.email, email.toLowerCase()))
				.limit(1)
			return rows.length > 0
		},
		async () => false,
	)

/** True when everyone left in an organization is being deleted, so nobody will be there to use it. */
export const isOrganizationClosing = (db: Db, organizationId: string) =>
	lookingForDeletion(
		async () => {
			const rows = await db
				.select({ closing: accountDeletions.userId })
				.from(member)
				.leftJoin(accountDeletions, eq(accountDeletions.userId, member.userId))
				.where(eq(member.organizationId, organizationId))
			return rows.length > 0 && rows.every((row) => row.closing !== null)
		},
		async () => false,
	)

/**
 * Takes a recorded deletion for one run, or undefined when another run has it. `byJob` counts the attempt,
 * before it is made, so that a run that dies is counted too.
 */
export async function claimAccountDeletion(
	db: Db,
	input: { userId: string; now: Date; byJob: boolean },
) {
	const { userId, now, byJob } = input
	const [row] = await db
		.update(accountDeletions)
		.set({
			claimedUntil: new Date(now.getTime() + LEASE_MS),
			...(byJob ? { attempts: sql`${accountDeletions.attempts} + 1` } : {}),
		})
		.where(and(eq(accountDeletions.userId, userId), unclaimed(now)))
		.returning()
	return row
}

/** Recorded deletions the job should take up, the longest waiting first. */
export async function dueAccountDeletions(db: Db, input: { now: Date; limit: number }) {
	const rows = await db
		.select({ userId: accountDeletions.userId })
		.from(accountDeletions)
		.where(and(lte(accountDeletions.nextAttemptAt, input.now), unclaimed(input.now)))
		.orderBy(asc(accountDeletions.nextAttemptAt))
		.limit(input.limit)
	return rows.map((row) => row.userId)
}

export async function noteDeletionStep(
	db: Db,
	input: { userId: string; step: (typeof accountDeletions.$inferSelect)['step']; now: Date },
) {
	await db
		.update(accountDeletions)
		.set({ step: input.step, claimedUntil: new Date(input.now.getTime() + LEASE_MS) })
		.where(eq(accountDeletions.userId, input.userId))
}

export async function keepPendingAccess(
	db: Db,
	input: { userId: string; pendingAccess: PendingAccess[] },
) {
	await db
		.update(accountDeletions)
		.set({ pendingAccess: input.pendingAccess })
		.where(eq(accountDeletions.userId, input.userId))
}

export async function pendingAccess(db: Db, userId: string): Promise<PendingAccess[]> {
	const [row] = await db
		.select({ pendingAccess: accountDeletions.pendingAccess })
		.from(accountDeletions)
		.where(eq(accountDeletions.userId, userId))
		.limit(1)
	return row?.pendingAccess ?? []
}

/**
 * Of these accounts at a provider, those another Hare account signs in with now, e.g. after signing up again.
 * Only a sign-in counts: `apple_tokens` can keep a row for an account that has since unlinked.
 */
export async function accountIdsUsedByOthers(
	db: Db,
	input: { userId: string; providerId: 'apple' | 'github'; accountIds: string[] },
): Promise<Set<string>> {
	const { userId, providerId, accountIds } = input
	if (accountIds.length === 0) return new Set()
	const linked = await db
		.select({ accountId: account.accountId })
		.from(account)
		.where(
			and(
				eq(account.providerId, providerId),
				inArray(account.accountId, accountIds),
				ne(account.userId, userId),
			),
		)
	return new Set(linked.map((row) => row.accountId))
}

/** Moves a claimed deletion's next turn, before the run, so that a run that dies waits too. */
export async function deferAccountDeletion(db: Db, input: { userId: string; nextAttemptAt: Date }) {
	await db
		.update(accountDeletions)
		.set({ nextAttemptAt: input.nextAttemptAt })
		.where(eq(accountDeletions.userId, input.userId))
}

/** Lets go of a deletion that is not finished, to be tried again at `nextAttemptAt`. */
export async function postponeAccountDeletion(
	db: Db,
	input: { userId: string; error: string; nextAttemptAt: Date },
) {
	await db
		.update(accountDeletions)
		.set({ lastError: input.error, nextAttemptAt: input.nextAttemptAt, claimedUntil: null })
		.where(eq(accountDeletions.userId, input.userId))
}

export async function completeAccountDeletion(db: Db, userId: string) {
	await db.delete(accountDeletions).where(eq(accountDeletions.userId, userId))
}

const tokenOf = (access: PendingAccess) =>
	access.provider === 'apple' ? access.refreshToken : access.githubToken

/**
 * Marks those that used every attempt as failed and returns every failed one. The job goes on trying them,
 * and any tokens they hold are dropped every time.
 */
export async function failedAccountDeletions(db: Db, now: Date) {
	const spent = and(gte(accountDeletions.attempts, MAX_DELETION_ATTEMPTS), unclaimed(now))
	const held = await db
		.select({ userId: accountDeletions.userId, pendingAccess: accountDeletions.pendingAccess })
		.from(accountDeletions)
		.where(and(spent, isNotNull(accountDeletions.pendingAccess)))
	for (const { userId, pendingAccess } of held) {
		if (!pendingAccess?.some(tokenOf)) continue
		// Marked, so that a later run does not take access it can no longer revoke for revoked.
		await db
			.update(accountDeletions)
			.set({
				pendingAccess: pendingAccess.map((access) => {
					if (!tokenOf(access)) return access
					return access.provider === 'apple'
						? { ...access, refreshToken: null, dropped: true }
						: { ...access, githubToken: null, dropped: true }
				}),
			})
			.where(and(eq(accountDeletions.userId, userId), spent))
	}
	await db
		.update(accountDeletions)
		.set({
			failedAt: sql`coalesce(${accountDeletions.failedAt}, ${now.getTime()})`,
			claimedUntil: null,
		})
		.where(spent)
	return db
		.select({
			userId: accountDeletions.userId,
			step: accountDeletions.step,
			lastError: accountDeletions.lastError,
		})
		.from(accountDeletions)
		.where(isNotNull(accountDeletions.failedAt))
}
