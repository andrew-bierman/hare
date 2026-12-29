import { account } from '@hare/data/auth-schema'
import { and, asc, eq } from 'drizzle-orm'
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
	run: async ({ db, principal }, input) => {
		const rows = await db
			.select({ id: account.id })
			.from(account)
			.where(eq(account.userId, principal.user.id))

		const target = rows.find((row) => row.id === input.accountId)
		if (!target) {
			throw new OperationError('NOT_FOUND', 'Linked sign-in method not found.')
		}
		if (rows.length <= 1) {
			throw new OperationError(
				'BAD_REQUEST',
				'Keep at least one sign-in method linked so you can sign back in.',
			)
		}

		await db
			.delete(account)
			.where(and(eq(account.id, input.accountId), eq(account.userId, principal.user.id)))

		return {
			unlinked: true as const,
			accountId: input.accountId,
		}
	},
})
