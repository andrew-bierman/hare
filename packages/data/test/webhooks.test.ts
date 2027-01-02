import { describe, expect, it, vi } from 'vitest'
import type { Db } from '../src/index'
import {
	getWebhookEndpoint,
	getWebhookEndpointById,
	hasWebhookDelivery,
	pruneWebhookDeliveries,
	recordWebhookDelivery,
	updateWebhookEndpointStatus,
} from '../src/webhooks'

describe('data/webhooks', () => {
	it('getWebhookEndpoint and getWebhookEndpointById return the first row or null', async () => {
		const row = { id: 'ep-1', agentId: 'ag-1' }
		const dbFound = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [row],
					}),
				}),
			}),
		} as unknown as Db
		const dbEmpty = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [],
					}),
				}),
			}),
		} as unknown as Db

		await expect(getWebhookEndpoint(dbFound, 'ag-1')).resolves.toEqual(row)
		await expect(getWebhookEndpoint(dbEmpty, 'ag-1')).resolves.toBeNull()
		await expect(
			getWebhookEndpointById(dbFound, { agentId: 'ag-1', endpointId: 'ep-1' }),
		).resolves.toEqual(row)
		await expect(
			getWebhookEndpointById(dbEmpty, { agentId: 'ag-1', endpointId: 'ep-1' }),
		).resolves.toBeNull()
	})

	it('hasWebhookDelivery returns true only when a matching delivery exists', async () => {
		const dbHit = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [{ webhookId: 'wh-1' }],
					}),
				}),
			}),
		} as unknown as Db
		const dbMiss = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [],
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			hasWebhookDelivery(dbHit, { endpointId: 'ep-1', webhookId: 'wh-1' }),
		).resolves.toBe(true)
		await expect(
			hasWebhookDelivery(dbMiss, { endpointId: 'ep-1', webhookId: 'wh-1' }),
		).resolves.toBe(false)
	})

	it('recordWebhookDelivery returns true only when meta.changes === 1', async () => {
		const makeDb = (result: unknown) =>
			({
				insert: () => ({
					values: () => ({
						onConflictDoNothing: async () => result,
					}),
				}),
			}) as unknown as Db

		await expect(
			recordWebhookDelivery(makeDb({ meta: { changes: 1 } }), {
				endpointId: 'ep-1',
				webhookId: 'wh-1',
				receivedAt: new Date(1_700_000_000_000),
			}),
		).resolves.toBe(true)

		await expect(
			recordWebhookDelivery(makeDb({ meta: { changes: 0 } }), {
				endpointId: 'ep-1',
				webhookId: 'wh-1',
			}),
		).resolves.toBe(false)

		await expect(
			recordWebhookDelivery(makeDb({}), {
				endpointId: 'ep-1',
				webhookId: 'wh-1',
			}),
		).resolves.toBe(false)
	})

	it('updateWebhookEndpointStatus and pruneWebhookDeliveries forward updates and delete counts', async () => {
		const whereMock = vi.fn(async () => {})
		const setMock = vi.fn(() => ({ where: whereMock }))
		const updateMock = vi.fn(() => ({ set: setMock }))
		const dbUpdate = { update: updateMock } as unknown as Db
		const receivedAt = new Date(1_700_000_000_000)

		await updateWebhookEndpointStatus(dbUpdate, {
			endpointId: 'ep-1',
			status: 'accepted',
			receivedAt,
		})
		expect(setMock).toHaveBeenCalledWith({ lastStatus: 'accepted', lastReceivedAt: receivedAt })
		expect(whereMock).toHaveBeenCalledOnce()

		await updateWebhookEndpointStatus(dbUpdate, {
			endpointId: 'ep-1',
			status: 'rejected',
			reason: 'member_left',
			receivedAt,
		})
		expect(setMock).toHaveBeenLastCalledWith({
			lastStatus: 'rejected',
			lastReceivedAt: receivedAt,
			lastRejectedAt: receivedAt,
			lastRejectionReason: 'member_left',
		})

		const dbDelete = (result: unknown) =>
			({
				delete: () => ({
					where: async () => result,
				}),
			}) as unknown as Db

		await expect(
			pruneWebhookDeliveries(dbDelete({ meta: { changes: 7 } }), receivedAt),
		).resolves.toBe(7)
		await expect(pruneWebhookDeliveries(dbDelete({}), receivedAt)).resolves.toBe(0)
	})
})
