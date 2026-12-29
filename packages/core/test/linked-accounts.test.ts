import type { Db } from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { listLinkedAccountsOp, unlinkAccountOp } from '../src/linked-accounts'
import type { Principal } from '../src/operation'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: async () => false,
	}
}

describe('linked-accounts operations', () => {
	it('listLinkedAccountsOp formats ISO timestamps for each linked account', async () => {
		const created = new Date(1_700_000_000_000)
		const updated = new Date(1_700_000_010_000)
		const db = {
			select: () => ({
				from: () => ({
					where: () => ({
						orderBy: async () => [
							{
								id: 'acc-1',
								providerId: 'github',
								accountId: 'gh-123',
								createdAt: created,
								updatedAt: updated,
							},
						],
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			listLinkedAccountsOp.run({ db, principal: makePrincipal() }, undefined),
		).resolves.toEqual({
			accounts: [
				{
					id: 'acc-1',
					providerId: 'github',
					accountId: 'gh-123',
					createdAt: created.toISOString(),
					updatedAt: updated.toISOString(),
				},
			],
		})
	})

	it('unlinkAccountOp rejects missing accounts and refuses to unlink the last sign-in method', async () => {
		const makeDb = (rows: Array<{ id: string }>) => {
			const deleteWhere = vi.fn(async () => {})
			const db = {
				select: () => ({
					from: () => ({
						where: async () => rows,
					}),
				}),
				delete: () => ({
					where: deleteWhere,
				}),
			} as unknown as Db
			return { db, deleteWhere }
		}

		const missing = makeDb([{ id: 'acc-1' }, { id: 'acc-2' }])
		await expect(
			unlinkAccountOp.run(
				{ db: missing.db, principal: makePrincipal() },
				{ accountId: 'acc-missing' },
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
		expect(missing.deleteWhere).not.toHaveBeenCalled()

		const lastOnly = makeDb([{ id: 'acc-1' }])
		await expect(
			unlinkAccountOp.run({ db: lastOnly.db, principal: makePrincipal() }, { accountId: 'acc-1' }),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })
		expect(lastOnly.deleteWhere).not.toHaveBeenCalled()

		const twoAccounts = makeDb([{ id: 'acc-1' }, { id: 'acc-2' }])
		await expect(
			unlinkAccountOp.run(
				{ db: twoAccounts.db, principal: makePrincipal() },
				{ accountId: 'acc-2' },
			),
		).resolves.toEqual({ unlinked: true, accountId: 'acc-2' })
		expect(twoAccounts.deleteWhere).toHaveBeenCalledOnce()
	})
})
