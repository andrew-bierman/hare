import type { Db } from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { listLinkedAccountsOp, unlinkAccountOp } from '../src/linked-accounts'
import type { Principal } from '../src/operation'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: () => Promise.resolve(false),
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
						orderBy: () =>
							Promise.resolve([
								{
									id: 'acc-1',
									providerId: 'github',
									accountId: 'gh-123',
									createdAt: created,
									updatedAt: updated,
								},
							]),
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

	it('unlinkAccountOp unlinks atomically in one DELETE RETURNING query and distinguishes missing vs sole account on 0 rows', async () => {
		const makeDb = (rows: Array<{ id: string }>, targetId: string) => {
			const hasTarget = rows.some((r) => r.id === targetId)
			const hasSibling = rows.some((r) => r.id !== targetId)
			let selectCalls = 0
			const returningMock = vi.fn(() =>
				Promise.resolve(hasTarget && hasSibling ? [{ id: targetId }] : []),
			)
			const db = {
				select: () => {
					selectCalls += 1
					return {
						from: () => ({
							where: () => ({
								limit: () => Promise.resolve(hasTarget ? [{ id: targetId }] : []),
							}),
						}),
					}
				},
				delete: () => ({
					where: () => ({
						returning: returningMock,
					}),
				}),
			} as unknown as Db
			// Building the exists(...) subquery invokes db.select() synchronously once before execution.
			const getExecutedFallbacks = () => Math.max(0, selectCalls - 1)
			return { db, returningMock, getExecutedFallbacks }
		}

		const missing = makeDb([{ id: 'acc-1' }, { id: 'acc-2' }], 'acc-missing')
		await expect(
			unlinkAccountOp.run(
				{ db: missing.db, principal: makePrincipal() },
				{ accountId: 'acc-missing' },
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })
		expect(missing.returningMock).toHaveBeenCalledOnce()
		expect(missing.getExecutedFallbacks()).toBe(1)

		const lastOnly = makeDb([{ id: 'acc-1' }], 'acc-1')
		await expect(
			unlinkAccountOp.run({ db: lastOnly.db, principal: makePrincipal() }, { accountId: 'acc-1' }),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })
		expect(lastOnly.returningMock).toHaveBeenCalledOnce()
		expect(lastOnly.getExecutedFallbacks()).toBe(1)

		const twoAccounts = makeDb([{ id: 'acc-1' }, { id: 'acc-2' }], 'acc-2')
		await expect(
			unlinkAccountOp.run(
				{ db: twoAccounts.db, principal: makePrincipal() },
				{ accountId: 'acc-2' },
			),
		).resolves.toEqual({ unlinked: true, accountId: 'acc-2' })
		expect(twoAccounts.returningMock).toHaveBeenCalledOnce()
		// Happy path resolves in a single conditional DELETE ... RETURNING without running the fallback SELECT.
		expect(twoAccounts.getExecutedFallbacks()).toBe(0)
	})
})
