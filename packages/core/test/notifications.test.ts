import type { Db } from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import {
	DEFAULT_NOTIFICATION_PREFERENCES,
	getNotificationPreferencesOp,
	listPushDevicesOp,
	loadNotificationPreferences,
	RegisterPushDeviceInput,
	registerPushDeviceOp,
	UnregisterPushDeviceInput,
	unregisterPushDeviceOp,
	updateNotificationPreferencesOp,
} from '../src/notifications'
import { OperationError, type Principal } from '../src/operation'

function makePrincipal(overrides: Partial<Principal> = {}): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		activeOrganizationId: 'org-1',
		isPlatformAdmin: async () => false,
		...overrides,
	}
}

describe('notifications schemas', () => {
	it('RegisterPushDeviceInput accepts token or deviceToken and rejects missing tokens', () => {
		expect(RegisterPushDeviceInput.safeParse({ token: '  abc  ', platform: 'ios' }).success).toBe(
			true,
		)
		expect(RegisterPushDeviceInput.safeParse({ deviceToken: 'xyz', platform: 'ios' }).success).toBe(
			true,
		)
		expect(RegisterPushDeviceInput.safeParse({ platform: 'ios' }).success).toBe(false)
		expect(RegisterPushDeviceInput.safeParse({ token: '   ', platform: 'ios' }).success).toBe(false)
	})

	it('UnregisterPushDeviceInput accepts token, deviceToken, or id and rejects empty input', () => {
		expect(UnregisterPushDeviceInput.safeParse({ id: 'dev-1' }).success).toBe(true)
		expect(UnregisterPushDeviceInput.safeParse({ token: 'tok-1' }).success).toBe(true)
		expect(UnregisterPushDeviceInput.safeParse({ deviceToken: 'tok-2' }).success).toBe(true)
		expect(UnregisterPushDeviceInput.safeParse({}).success).toBe(false)
	})
})

describe('push device operations', () => {
	it('listPushDevicesOp maps rows to ISO timestamps', async () => {
		const createdAt = new Date('2026-01-01T00:00:00.000Z')
		const updatedAt = new Date('2026-01-02T00:00:00.000Z')
		const db = {
			select: () => ({
				from: () => ({
					where: () => ({
						orderBy: async () => [
							{ id: 'dev-1', token: 'tok-1', platform: 'ios', createdAt, updatedAt },
						],
					}),
				}),
			}),
		} as unknown as Db

		const out = await listPushDevicesOp.run({ db, principal: makePrincipal() }, undefined)
		expect(out).toEqual({
			devices: [
				{
					id: 'dev-1',
					token: 'tok-1',
					platform: 'ios',
					createdAt: '2026-01-01T00:00:00.000Z',
					updatedAt: '2026-01-02T00:00:00.000Z',
				},
			],
		})
	})

	it('registerPushDeviceOp accepts deviceToken alias and throws CONFLICT when owned by another user', async () => {
		const createdAt = new Date('2026-01-01T00:00:00.000Z')
		const updatedAt = new Date('2026-01-01T00:00:00.000Z')
		const valuesCalls: unknown[] = []

		const okDb = {
			insert: () => ({
				values: (val: unknown) => {
					valuesCalls.push(val)
					return {
						onConflictDoUpdate: () => ({
							returning: async () => [
								{ id: 'dev-2', token: 'tok-alias', platform: 'ios', createdAt, updatedAt },
							],
						}),
					}
				},
			}),
		} as unknown as Db

		const saved = await registerPushDeviceOp.run(
			{ db: okDb, principal: makePrincipal() },
			{ deviceToken: 'tok-alias', platform: 'ios' },
		)
		expect(saved.token).toBe('tok-alias')
		expect(valuesCalls[0]).toMatchObject({ userId: 'user-1', token: 'tok-alias', platform: 'ios' })

		const conflictDb = {
			insert: () => ({
				values: () => ({
					onConflictDoUpdate: () => ({
						returning: async () => [],
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			registerPushDeviceOp.run(
				{ db: conflictDb, principal: makePrincipal() },
				{ token: 'tok-other', platform: 'ios' },
			),
		).rejects.toMatchObject({
			status: 'CONFLICT',
		})
	})

	it('unregisterPushDeviceOp returns deleted:true when matched and throws NOT_FOUND otherwise', async () => {
		const okDb = {
			delete: () => ({
				where: () => ({
					returning: async () => [{ id: 'dev-1' }],
				}),
			}),
		} as unknown as Db

		await expect(
			unregisterPushDeviceOp.run({ db: okDb, principal: makePrincipal() }, { id: 'dev-1' }),
		).resolves.toEqual({ deleted: true })

		const missingDb = {
			delete: () => ({
				where: () => ({
					returning: async () => [],
				}),
			}),
		} as unknown as Db

		await expect(
			unregisterPushDeviceOp.run(
				{ db: missingDb, principal: makePrincipal() },
				{ deviceToken: 'missing' },
			),
		).rejects.toThrow(OperationError)
	})
})

describe('notification preferences operations', () => {
	it('loadNotificationPreferences and getNotificationPreferencesOp return defaults when missing', async () => {
		const db = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [],
					}),
				}),
			}),
		} as unknown as Db

		await expect(loadNotificationPreferences({ db, principal: makePrincipal() })).resolves.toEqual(
			DEFAULT_NOTIFICATION_PREFERENCES,
		)
		await expect(
			getNotificationPreferencesOp.run({ db, principal: makePrincipal() }, undefined),
		).resolves.toEqual(DEFAULT_NOTIFICATION_PREFERENCES)
	})

	it('updateNotificationPreferencesOp merges partial updates with existing preferences', async () => {
		const upsertValues: unknown[] = []
		const onConflictSpy = vi.fn(async () => undefined)
		const db = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [
							{
								runCompleted: false,
								approvalRequired: true,
								scheduledTaskFailed: false,
								quietHoursEnabled: true,
							},
						],
					}),
				}),
			}),
			insert: () => ({
				values: (val: unknown) => {
					upsertValues.push(val)
					return { onConflictDoUpdate: onConflictSpy }
				},
			}),
		} as unknown as Db

		const out = await updateNotificationPreferencesOp.run(
			{ db, principal: makePrincipal() },
			{ runCompleted: true, quietHoursEnabled: false },
		)

		expect(out).toEqual({
			runCompleted: true,
			approvalRequired: true,
			scheduledTaskFailed: false,
			quietHoursEnabled: false,
		})
		expect(upsertValues[0]).toMatchObject({
			userId: 'user-1',
			runCompleted: true,
			approvalRequired: true,
			scheduledTaskFailed: false,
			quietHoursEnabled: false,
		})
		expect(onConflictSpy).toHaveBeenCalledTimes(1)
	})
})
