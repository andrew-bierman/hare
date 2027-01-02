// The GitHub side of deleting an account (delete-account.ts): the grants there are, and ending them.
import { accountIdsUsedByOthers, type Db, pendingAccess } from '@hare/data'
import { account } from '@hare/data/auth-schema'
import type { PendingGithubGrant } from '@hare/data/schema'
import { and, eq, isNotNull } from 'drizzle-orm'
import type { OperationDeps } from './operation'

/** Read before the rows go. */
export async function githubGrantsOf(db: Db, userId: string): Promise<PendingGithubGrant[]> {
	const rows = await db
		.select({ githubId: account.accountId, githubToken: account.accessToken })
		.from(account)
		.where(
			and(
				eq(account.userId, userId),
				eq(account.providerId, 'github'),
				isNotNull(account.accessToken),
			),
		)
	return rows.map((row) => ({ provider: 'github', ...row }))
}

/** False when a grant is still there and Hare could not end it. */
export async function endGithubGrants(ctx: OperationDeps, userId: string) {
	const pending = (await pendingAccess(ctx.db, userId)).filter(
		(entry) => entry.provider === 'github',
	)
	// Ending the grant would also end the access of an account made since with the same GitHub account.
	const inUse = await accountIdsUsedByOthers(ctx.db, {
		userId,
		providerId: 'github',
		accountIds: pending.map(({ githubId }) => githubId),
	})
	let ended = true
	for (const { githubId, githubToken } of pending) {
		if (inUse.has(githubId)) continue
		if (!githubToken || !ctx.revokeGithubGrant) {
			ended = false
			continue
		}
		try {
			await ctx.revokeGithubGrant(githubToken)
		} catch (error) {
			// The status and kind of error only: a message may quote what was sent.
			const { name, status } = error as { name?: string; status?: number }
			console.error('Could not end a GitHub grant', name, status ?? 'no response')
			ended = false
		}
	}
	return ended
}
