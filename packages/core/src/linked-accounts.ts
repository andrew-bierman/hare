import { account } from '@hare/data/auth-schema'
import { and, asc, eq, exists, ne } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import * as z from 'zod'
import { defineOperation, OperationError } from './operation'

export const LinkedAccountOutput = z.object({
	id: z.string(),
	providerId: z.string(),
	accountId: z.string(),
	createdAt: z.string(),
	updatedAt: z.string(),
})

export const LinkedAccountsOutput = z.object({
	accounts: z.array(LinkedAccountOutput),
})

export const UnlinkAccountInput = z.object({
	accountId: z.string().min(1),
})

export const UnlinkedAccountOutput = z.object({
	unlinked: z.literal(true),
	accountId: z.string(),
})

export const listLinkedAccountsOp = defineOperation({
	name: 'listLinkedAccounts',
	summary: 'List sign-in methods linked to the signed-in user account',
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/me/linked-accounts' },
	input: z.void(),
	output: LinkedAccountsOutput,
	run: async ({ db, principal }) => {
		const rows = await db
			.select({
				id: account.id,
				providerId: account.providerId,
				accountId: account.accountId,
				createdAt: account.createdAt,
				updatedAt: account.updatedAt,
			})
			.from(account)
			.where(eq(account.userId, principal.user.id))
			.orderBy(asc(account.createdAt))

		return {
			accounts: rows.map((row) => ({
				id: row.id,
				providerId: row.providerId,
				accountId: row.accountId,
				createdAt: row.createdAt.toISOString(),
				updatedAt: row.updatedAt.toISOString(),
			})),
		}
	},
})

export const unlinkAccountOp = defineOperation({
	name: 'unlinkAccount',
	summary: 'Unlink a sign-in method from the signed-in user account',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/me/linked-accounts/:accountId' },
	input: UnlinkAccountInput,
	output: UnlinkedAccountOutput,
	run: async ({ db, principal, background, endUnlinkedAppleAccess }, input) => {
		const sibling = alias(account, 'sibling')
		const deleted = await db
			.delete(account)
			.where(
				and(
					eq(account.id, input.accountId),
					eq(account.userId, principal.user.id),
					exists(
						db
							.select({ id: sibling.id })
							.from(sibling)
							.where(and(eq(sibling.userId, principal.user.id), ne(sibling.id, input.accountId))),
					),
				),
			)
			.returning({
				providerId: account.providerId,
				accountId: account.accountId,
				refreshToken: account.refreshToken,
			})

		const [unlinked] = deleted
		if (unlinked) {
			// The website unlinks through Better Auth, whose delete hook does this. This delete bypasses it.
			if (unlinked.providerId === 'apple' && endUnlinkedAppleAccess) {
				const ending = endUnlinkedAppleAccess({ userId: principal.user.id, ...unlinked })
				if (background) background(ending)
				else await ending
			}
			return {
				unlinked: true as const,
				accountId: input.accountId,
			}
		}

		// Distinguish missing account from refusing to delete the user's sole remaining sign-in method.
		const [existing] = await db
			.select({ id: account.id })
			.from(account)
			.where(and(eq(account.id, input.accountId), eq(account.userId, principal.user.id)))
			.limit(1)

		if (!existing) {
			throw new OperationError('NOT_FOUND', 'Linked sign-in method not found.')
		}
		throw new OperationError(
			'BAD_REQUEST',
			'Keep at least one sign-in method linked so you can sign back in.',
		)
	},
})
