import type { Db } from '@hare/data'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	acceptInviteOp,
	changeMemberRoleOp,
	createInviteLinkOp,
	getInviteInfo,
	leaveOrganizationOp,
	listMembersAndInvitesOp,
	removeMemberOp,
	revokeInviteOp,
} from '../src/members'
import { OperationError, type Principal } from '../src/operation'

function makePrincipal(overrides: Partial<Principal> = {}): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		activeOrganizationId: 'org-1',
		isPlatformAdmin: () => Promise.resolve(false),
		...overrides,
	}
}

afterEach(() => {
	vi.restoreAllMocks()
})

describe('getInviteInfo', () => {
	it('returns null when invitation is missing', async () => {
		const db = {
			select: () => ({
				from: () => ({
					innerJoin: () => ({
						where: () => ({
							limit: async () => [],
						}),
					}),
				}),
			}),
		} as unknown as Db

		await expect(getInviteInfo({ db, invitationId: 'inv-missing' })).resolves.toBeNull()
	})

	it('computes expired and valid flags from status and expiresAt', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
		const future = new Date(1_700_000_060_000)
		const past = new Date(1_699_999_000_000)

		const makeDb = (row: {
			id: string
			organizationId: string
			organizationName: string
			role: string | null
			status: string
			expiresAt: Date
		}) =>
			({
				select: () => ({
					from: () => ({
						innerJoin: () => ({
							where: () => ({
								limit: async () => [row],
							}),
						}),
					}),
				}),
			}) as unknown as Db

		await expect(
			getInviteInfo({
				db: makeDb({
					id: 'inv-1',
					organizationId: 'org-1',
					organizationName: 'Acme',
					role: null,
					status: 'pending',
					expiresAt: future,
				}),
				invitationId: 'inv-1',
			}),
		).resolves.toEqual({
			id: 'inv-1',
			organizationId: 'org-1',
			organizationName: 'Acme',
			role: 'member',
			status: 'pending',
			expiresAt: future.toISOString(),
			expired: false,
			valid: true,
		})

		await expect(
			getInviteInfo({
				db: makeDb({
					id: 'inv-2',
					organizationId: 'org-1',
					organizationName: 'Acme',
					role: 'admin',
					status: 'pending',
					expiresAt: past,
				}),
				invitationId: 'inv-2',
			}),
		).resolves.toMatchObject({
			expired: true,
			valid: false,
			role: 'admin',
		})
	})
})

describe('listMembersAndInvitesOp & createInviteLinkOp & revokeInviteOp', () => {
	it('listMembersAndInvitesOp maps members and pending invitations', async () => {
		const expiresAt = new Date('2026-05-01T00:00:00.000Z')
		let selectCall = 0
		const db = {
			select: () => {
				selectCall += 1
				if (selectCall === 1) {
					return {
						from: () => ({
							innerJoin: () => ({
								where: () => ({
									orderBy: async () => [
										{
											id: 'mem-1',
											userId: 'user-1',
											role: 'owner',
											name: 'Andrew',
											email: 'a@hare.test',
											image: null,
										},
									],
								}),
							}),
						}),
					}
				}
				return {
					from: () => ({
						where: async () => [
							{ id: 'inv-1', role: null, expiresAt, email: 'abc@invite.hare.invalid' },
							{ id: 'inv-2', role: 'admin', expiresAt, email: 'b@hare.test' },
						],
					}),
				}
			},
		} as unknown as Db

		const out = await listMembersAndInvitesOp.run(
			{ db, principal: makePrincipal(), org: { id: 'org-1', role: 'owner' } },
			undefined,
		)

		expect(out).toEqual({
			role: 'owner',
			organizationId: 'org-1',
			members: [
				{
					id: 'mem-1',
					userId: 'user-1',
					role: 'owner',
					name: 'Andrew',
					email: 'a@hare.test',
					image: null,
				},
			],
			invitations: [
				// A link invite's placeholder address is not shown; an emailed invite's is.
				{ id: 'inv-1', role: 'member', expiresAt: expiresAt.toISOString(), email: null },
				{ id: 'inv-2', role: 'admin', expiresAt: expiresAt.toISOString(), email: 'b@hare.test' },
			],
		})

		const batchSpy = vi.fn(() =>
			Promise.resolve([
				[
					{
						id: 'mem-1',
						userId: 'user-1',
						role: 'owner',
						name: 'Andrew',
						email: 'a@hare.test',
						image: null,
					},
				],
				[{ id: 'inv-1', role: 'admin', expiresAt, email: 'b@hare.test' }],
			]),
		)
		const batchedDb = { ...db, batch: batchSpy } as unknown as Db
		selectCall = 0
		const batchedOut = await listMembersAndInvitesOp.run(
			{ db: batchedDb, principal: makePrincipal(), org: { id: 'org-1', role: 'owner' } },
			undefined,
		)
		expect(batchSpy).toHaveBeenCalledTimes(1)
		expect(batchedOut.invitations[0]?.role).toBe('admin')
		expect(batchedOut.invitations[0]?.email).toBe('b@hare.test')
	})

	it('createInviteLinkOp creates a synthetic link invite with 48h expiry', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
		const inserted: unknown[] = []
		const db = {
			insert: () => ({
				values: async (val: unknown) => {
					inserted.push(val)
				},
			}),
		} as unknown as Db

		const out = await createInviteLinkOp.run(
			{ db, principal: makePrincipal(), org: { id: 'org-1', role: 'admin' } },
			undefined,
		)

		expect(out).toMatchObject({
			organizationId: 'org-1',
			role: 'member',
			status: 'pending',
			expiresAt: new Date(1_700_000_000_000 + 48 * 60 * 60 * 1000).toISOString(),
		})
		expect(inserted[0]).toMatchObject({
			organizationId: 'org-1',
			role: 'member',
			status: 'pending',
			inviterId: 'user-1',
		})
		expect((inserted[0] as { email: string }).email).toMatch(/@invite\.hare\.invalid$/)
	})

	it('revokeInviteOp handles success, idempotent canceled, missing NOT_FOUND, and accepted CONFLICT', async () => {
		const okDb = {
			update: () => ({
				set: () => ({
					where: () => ({
						returning: async () => [{ id: 'inv-1', status: 'canceled' }],
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			revokeInviteOp.run(
				{ db: okDb, principal: makePrincipal(), org: { id: 'org-1', role: 'admin' } },
				{ invitationId: 'inv-1' },
			),
		).resolves.toEqual({ id: 'inv-1', status: 'canceled' })

		const makeFallbackDb = (existingRows: Array<{ status: string }>) =>
			({
				update: () => ({
					set: () => ({
						where: () => ({
							returning: async () => [],
						}),
					}),
				}),
				select: () => ({
					from: () => ({
						where: () => ({
							limit: async () => existingRows,
						}),
					}),
				}),
			}) as unknown as Db

		await expect(
			revokeInviteOp.run(
				{
					db: makeFallbackDb([{ status: 'canceled' }]),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ invitationId: 'inv-1' },
			),
		).resolves.toEqual({ id: 'inv-1', status: 'canceled' })

		await expect(
			revokeInviteOp.run(
				{
					db: makeFallbackDb([]),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ invitationId: 'inv-missing' },
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })

		await expect(
			revokeInviteOp.run(
				{
					db: makeFallbackDb([{ status: 'accepted' }]),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ invitationId: 'inv-used' },
			),
		).rejects.toMatchObject({ status: 'CONFLICT' })
	})
})

describe('acceptInviteOp', () => {
	it('rejects canceled, used, expired, and mismatched-email invites', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
		const future = new Date(1_700_000_060_000)
		const past = new Date(1_699_999_000_000)

		const makeInviteDb = (
			inv: Record<string, unknown> | null,
			userRow?: { email: string; emailVerified: boolean },
			memberRow?: { organizationId: string; role: string },
		) => {
			let selectCount = 0
			return {
				select: () => ({
					from: () => ({
						where: () => ({
							limit: async () => {
								selectCount += 1
								if (selectCount === 1) return inv ? [inv] : []
								if (selectCount === 2) return userRow ? [userRow] : []
								return memberRow ? [memberRow] : []
							},
						}),
					}),
				}),
			} as unknown as Db
		}

		await expect(
			acceptInviteOp.run(
				{ db: makeInviteDb(null), principal: makePrincipal({ activeOrganizationId: null }) },
				{ invitationId: 'inv-1' },
			),
		).rejects.toMatchObject({ status: 'BAD_REQUEST', message: 'Invitation not found.' })

		await expect(
			acceptInviteOp.run(
				{
					db: makeInviteDb({
						id: 'inv-1',
						organizationId: 'org-1',
						status: 'canceled',
						email: 'x@invite.hare.invalid',
						expiresAt: future,
					}),
					principal: makePrincipal(),
				},
				{ invitationId: 'inv-1' },
			),
		).rejects.toMatchObject({
			status: 'BAD_REQUEST',
			message: 'This invitation has been revoked.',
		})

		await expect(
			acceptInviteOp.run(
				{
					db: makeInviteDb({
						id: 'inv-1',
						organizationId: 'org-1',
						status: 'pending',
						email: 'x@invite.hare.invalid',
						expiresAt: past,
					}),
					principal: makePrincipal(),
				},
				{ invitationId: 'inv-1' },
			),
		).rejects.toMatchObject({
			status: 'BAD_REQUEST',
			message: 'This invitation has expired.',
		})

		await expect(
			acceptInviteOp.run(
				{
					db: makeInviteDb(
						{
							id: 'inv-1',
							organizationId: 'org-1',
							status: 'pending',
							email: 'other@hare.test',
							expiresAt: future,
						},
						{ email: 'a@hare.test', emailVerified: true },
						{ organizationId: 'org-1', role: 'admin' },
					),
					principal: makePrincipal(),
				},
				{ invitationId: 'inv-1' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'This invitation is for another email address.',
		})
	})

	it('overlaps email verification and existing-membership reads for emailed invites', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
		const future = new Date(1_700_000_060_000)
		let selectCount = 0
		let inFlight = 0
		let maxInFlight = 0
		let releaseReads!: () => void
		const gate = new Promise<void>((resolve) => {
			releaseReads = resolve
		})

		const db = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => {
							selectCount += 1
							if (selectCount === 1) {
								return [
									{
										id: 'inv-emailed',
										organizationId: 'org-1',
										status: 'pending',
										email: 'a@hare.test',
										expiresAt: future,
									},
								]
							}
							const currentCall = selectCount
							inFlight += 1
							maxInFlight = Math.max(maxInFlight, inFlight)
							if (inFlight === 2) releaseReads()
							await gate
							inFlight -= 1
							return currentCall === 2
								? [{ email: 'a@hare.test', emailVerified: true }]
								: [{ organizationId: 'org-1', role: 'admin' }]
						},
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			acceptInviteOp.run({ db, principal: makePrincipal() }, { invitationId: 'inv-emailed' }),
		).resolves.toEqual({ organizationId: 'org-1', role: 'admin' })
		expect(maxInFlight).toBe(2)
	})

	it('batches the account and membership reads for emailed invites via db.batch', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
		const future = new Date(1_700_000_060_000)
		const makeDb = (batchSpy: ReturnType<typeof vi.fn>) => {
			let selectCount = 0
			return {
				select: () => ({
					from: () => ({
						where: () => ({
							limit: () => {
								selectCount += 1
								if (selectCount === 1) {
									return Promise.resolve([
										{
											id: 'inv-emailed',
											organizationId: 'org-1',
											status: 'pending',
											email: 'a@hare.test',
											expiresAt: future,
										},
									])
								}
								// The Promise.all fallback would read these standalone; return nothing
								// so only the db.batch branch can succeed.
								return Promise.resolve([])
							},
						}),
					}),
				}),
				batch: batchSpy,
			} as unknown as Db
		}

		const batchSpy = vi.fn((_queries: unknown[]) =>
			Promise.resolve([
				[{ email: 'a@hare.test', emailVerified: true }],
				[{ organizationId: 'org-1', role: 'admin' }],
			]),
		)
		await expect(
			acceptInviteOp.run(
				{ db: makeDb(batchSpy), principal: makePrincipal() },
				{ invitationId: 'inv-emailed' },
			),
		).resolves.toEqual({ organizationId: 'org-1', role: 'admin' })
		expect(batchSpy).toHaveBeenCalledTimes(1)
		expect(batchSpy.mock.calls[0]?.[0]).toHaveLength(2)

		const mismatchSpy = vi.fn((_queries: unknown[]) =>
			Promise.resolve([
				[{ email: 'other@hare.test', emailVerified: true }],
				[{ organizationId: 'org-1', role: 'admin' }],
			]),
		)
		await expect(
			acceptInviteOp.run(
				{ db: makeDb(mismatchSpy), principal: makePrincipal() },
				{ invitationId: 'inv-emailed' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'This invitation is for another email address.',
		})
		expect(mismatchSpy).toHaveBeenCalledTimes(1)
	})

	it('returns existing membership without modifying invitation, or batches join when new', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
		const future = new Date(1_700_000_060_000)

		let selectCount = 0
		const existingMemberDb = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => {
							selectCount += 1
							if (selectCount === 1) {
								return [
									{
										id: 'inv-1',
										organizationId: 'org-1',
										status: 'pending',
										email: 'x@invite.hare.invalid',
										expiresAt: future,
									},
								]
							}
							return [{ organizationId: 'org-1', role: 'admin' }]
						},
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			acceptInviteOp.run(
				{ db: existingMemberDb, principal: makePrincipal() },
				{ invitationId: 'inv-1' },
			),
		).resolves.toEqual({ organizationId: 'org-1', role: 'admin' })

		let joinSelectCount = 0
		const batchSpy = vi.fn(() =>
			Promise.resolve([[{ organizationId: 'org-1', role: 'member' }], []]),
		)
		const joinDb = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => {
							joinSelectCount += 1
							if (joinSelectCount === 1) {
								return [
									{
										id: 'inv-1',
										organizationId: 'org-1',
										status: 'pending',
										email: 'x@invite.hare.invalid',
										expiresAt: future,
									},
								]
							}
							return []
						},
					}),
				}),
			}),
			insert: () => ({
				select: () => ({
					returning: () => ({}),
				}),
			}),
			update: () => ({
				set: () => ({
					where: () => ({}),
				}),
			}),
			batch: batchSpy,
		} as unknown as Db

		await expect(
			acceptInviteOp.run({ db: joinDb, principal: makePrincipal() }, { invitationId: 'inv-1' }),
		).resolves.toEqual({ organizationId: 'org-1', role: 'member' })
		expect(batchSpy).toHaveBeenCalledTimes(1)
	})
})

describe('changeMemberRoleOp & removeMemberOp & leaveOrganizationOp', () => {
	it('changeMemberRoleOp enforces self-change and owner-protection rules', async () => {
		const makeMemberDb = (target: { id: string; userId: string; role: string } | null) =>
			({
				select: () => ({
					from: () => ({
						where: () => ({
							limit: async () => (target ? [target] : []),
							orderBy: () => ({
								limit: async () => [],
							}),
						}),
					}),
				}),
			}) as unknown as Db

		await expect(
			changeMemberRoleOp.run(
				{
					db: makeMemberDb({ id: 'm-1', userId: 'user-1', role: 'owner' }),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'owner' },
				},
				{ memberId: 'm-1', role: 'admin' },
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN' })

		await expect(
			changeMemberRoleOp.run(
				{
					db: makeMemberDb({ id: 'm-2', userId: 'user-2', role: 'owner' }),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ memberId: 'm-2', role: 'member' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: "Only another owner can change an owner's role.",
		})

		await expect(
			changeMemberRoleOp.run(
				{
					db: makeMemberDb({ id: 'm-2', userId: 'user-2', role: 'member' }),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ memberId: 'm-2', role: 'owner' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'Only an owner can make someone an owner.',
		})

		const batchSpy = vi.fn((ops: unknown[]) => Promise.all(ops))
		const demoteDb = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [{ id: 'm-2', userId: 'user-2', role: 'owner' }],
						orderBy: () => ({
							limit: async () => [],
						}),
					}),
				}),
			}),
			update: () => ({
				set: () => ({
					where: () => ({
						returning: async () => [{ id: 'm-2', role: 'admin' }],
					}),
				}),
			}),
			batch: batchSpy,
		} as unknown as Db

		await expect(
			changeMemberRoleOp.run(
				{
					db: demoteDb,
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'owner' },
				},
				{ memberId: 'm-2', role: 'admin' },
			),
		).resolves.toEqual({ id: 'm-2', role: 'admin' })
		expect(batchSpy).toHaveBeenCalledTimes(1)
		expect(batchSpy.mock.calls[0]?.[0]).toHaveLength(2)
	})

	it('removeMemberOp prevents self-removal and admin removing owner, and removes valid target', async () => {
		const makeDb = (target: { id: string; userId: string; role: string } | null) => {
			const batchSpy = vi.fn((ops: unknown[]) => Promise.all(ops))
			const db = {
				select: () => ({
					from: () => ({
						where: () => ({
							limit: async () => (target ? [target] : []),
							orderBy: () => ({
								limit: async () => [],
							}),
						}),
					}),
				}),
				insert: () => ({ select: () => ({ onConflictDoNothing: async () => undefined }) }),
				delete: () => ({
					where: () => ({
						returning: async () => (target ? [{ id: target.id }] : []),
					}),
				}),
				update: () => ({
					set: () => ({
						where: async () => undefined,
					}),
				}),
				batch: batchSpy,
			} as unknown as Db
			return { db, batchSpy }
		}

		await expect(
			removeMemberOp.run(
				{
					db: makeDb({ id: 'm-1', userId: 'user-1', role: 'owner' }).db,
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'owner' },
				},
				{ memberId: 'm-1' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'Use Leave organization to remove yourself.',
		})

		await expect(
			removeMemberOp.run(
				{
					db: makeDb({ id: 'm-2', userId: 'user-2', role: 'owner' }).db,
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ memberId: 'm-2' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
			message: 'Only another owner can remove an owner.',
		})

		const valid = makeDb({ id: 'm-2', userId: 'user-2', role: 'member' })
		await expect(
			removeMemberOp.run(
				{
					db: valid.db,
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'admin' },
				},
				{ memberId: 'm-2' },
			),
		).resolves.toEqual({ id: 'm-2' })
		expect(valid.batchSpy).toHaveBeenCalledTimes(1)
		expect(valid.batchSpy.mock.calls[0]?.[0]).toHaveLength(3)
	})

	it('leaveOrganizationOp blocks sole owner and allows non-sole member to leave', async () => {
		const soleOwnerBatchSpy = vi.fn(async (ops: unknown[]) => Promise.all(ops))
		const soleOwnerDb = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [{ id: 'm-1', role: 'owner' }],
						orderBy: () => ({
							limit: async () => [],
						}),
					}),
				}),
			}),
			insert: () => ({ select: () => ({ onConflictDoNothing: async () => undefined }) }),
			delete: () => ({
				where: () => ({
					returning: async () => [],
				}),
			}),
			update: () => ({
				set: () => ({
					where: async () => undefined,
				}),
			}),
			batch: soleOwnerBatchSpy,
		} as unknown as Db

		await expect(
			leaveOrganizationOp.run(
				{ db: soleOwnerDb, principal: makePrincipal(), org: { id: 'org-1', role: 'owner' } },
				undefined,
			),
		).rejects.toThrow(OperationError)
		expect(soleOwnerBatchSpy).toHaveBeenCalledTimes(1)

		const memberBatchSpy = vi.fn(async (ops: unknown[]) => Promise.all(ops))
		const memberDb = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [{ id: 'm-2', role: 'member' }],
						orderBy: () => ({
							limit: async () => [],
						}),
					}),
				}),
			}),
			insert: () => ({ select: () => ({ onConflictDoNothing: async () => undefined }) }),
			delete: () => ({
				where: () => ({
					returning: async () => [{ id: 'm-2' }],
				}),
			}),
			update: () => ({
				set: () => ({
					where: async () => undefined,
				}),
			}),
			batch: memberBatchSpy,
		} as unknown as Db

		await expect(
			leaveOrganizationOp.run(
				{ db: memberDb, principal: makePrincipal(), org: { id: 'org-1', role: 'member' } },
				undefined,
			),
		).resolves.toEqual({ organizationId: 'org-1' })
		expect(memberBatchSpy).toHaveBeenCalledTimes(1)
		expect(memberBatchSpy.mock.calls[0]?.[0]).toHaveLength(3)
	})
})
