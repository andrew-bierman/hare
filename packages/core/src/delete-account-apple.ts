// The Apple side of deleting an account (delete-account.ts): what access there is, and ending it.
import { accountIdsUsedByOthers, type Db, pendingAccess } from '@hare/data'
import { account } from '@hare/data/auth-schema'
import { appleTokens } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import type { AppleToken, OperationDeps } from './operation'

/**
 * Each way this person let Hare into an Apple Account, read before the rows go. Without a token only they can
 * end it. Empty when they never used Sign in with Apple.
 */
export async function appleAccessOf(db: Db, userId: string) {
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
				? [{ appleId, client: 'web' as const, refreshToken }]
				: [],
		),
	].map(({ appleId, client, refreshToken }) => ({
		provider: 'apple' as const,
		appleId,
		client,
		refreshToken,
	}))
}

/**
 * Step 5. `revoked` is false when asking again may help; `remains` when Hare may still have access, which
 * only the person can end.
 */
export async function endAppleAccess(ctx: OperationDeps, userId: string) {
	const pending = (await pendingAccess(ctx.db, userId)).filter(
		(entry) => entry.provider === 'apple',
	)
	// Revoking would also end the access of an account made since with the same Apple Account.
	const inUse = await accountIdsUsedByOthers(ctx.db, {
		userId,
		providerId: 'apple',
		accountIds: pending.flatMap(({ appleId }) => (appleId ? [appleId] : [])),
	})
	const access = pending.filter(({ appleId }) => !inUse.has(appleId))
	const tokens: AppleToken[] = access.flatMap(({ client, refreshToken }) =>
		refreshToken ? [{ client, refreshToken }] : [],
	)
	let revoked = tokens.length === 0
	if (!revoked && ctx.revokeAppleTokens)
		try {
			revoked = await ctx.revokeAppleTokens(tokens)
		} catch (error) {
			console.error('Revoking Apple tokens failed', error)
		}
	// A token cleared before Apple confirmed is not revoked, though there is nothing left to revoke it with.
	const dropped = access.some((entry) => entry.dropped)
	return {
		revoked: revoked && !dropped,
		remains: !revoked || dropped || tokens.length !== access.length,
	}
}
