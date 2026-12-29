import * as kit from '@hare/kit'
import { describe, expect, it, vi } from 'vitest'
import type { Db } from '../src/index'
import { deliverPushNotification, notifyUser, type PushFetch } from '../src/push'

describe('data/push', () => {
	it('notifyUser returns zero counts without querying DB when VAPID config is missing or blank', async () => {
		const selectMock = vi.fn()
		const fakeDb = { select: selectMock } as unknown as Db

		await expect(
			notifyUser({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				vapidPublicKey: '   ',
				vapidPrivateKey: 'priv',
				vapidSubject: 'mailto:ops@hare.test',
			}),
		).resolves.toEqual({ delivered: 0, pruned: 0 })

		await expect(
			notifyUser({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				vapidPublicKey: 'pub',
				vapidPrivateKey: 'priv',
			}),
		).resolves.toEqual({ delivered: 0, pruned: 0 })

		expect(selectMock).not.toHaveBeenCalled()
	})

	it('deliverPushNotification returns zero counts when user has no enabled subscriptions', async () => {
		const fakeDb = {
			select: () => ({
				from: () => ({
					where: async () => [],
				}),
			}),
		} as unknown as Db
		const fetchMock = vi.fn() as unknown as PushFetch

		await expect(
			deliverPushNotification({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				vapidPublicKey: 'pub',
				vapidPrivateKey: 'priv',
				vapidSubject: 'mailto:ops@hare.test',
				fetch: fetchMock,
			}),
		).resolves.toEqual({ delivered: 0, pruned: 0 })
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('delivers 201s, prunes 404/410s, skips disallowed endpoints, and isolates errors', async () => {
		const deleteWhereMock = vi.fn(async () => {})
		const rows = [
			{
				id: 'sub-blocked',
				endpoint: 'http://127.0.0.1/push',
				p256dh: 'p1',
				auth: 'a1',
				preview: true,
			},
			{
				id: 'sub-ok',
				endpoint: 'https://push.example/ok',
				p256dh: 'p2',
				auth: 'a2',
				preview: true,
			},
			{
				id: 'sub-gone',
				endpoint: 'https://push.example/gone',
				p256dh: 'p3',
				auth: 'a3',
				preview: false,
			},
			{
				id: 'sub-err',
				endpoint: 'https://push.example/err',
				p256dh: 'p4',
				auth: 'a4',
				preview: true,
			},
		]

		const fakeDb = {
			select: () => ({
				from: () => ({
					where: async () => rows,
				}),
			}),
			delete: () => ({
				where: deleteWhereMock,
			}),
		} as unknown as Db

		const buildSpy = vi.spyOn(kit, 'buildPushPayload').mockReturnValue('{"title":"Done"}')
		const encryptSpy = vi.spyOn(kit, 'encryptPushPayload').mockResolvedValue({
			body: new Uint8Array([1, 2, 3]),
			headers: { 'Content-Encoding': 'aes128gcm' },
		})
		const jwtSpy = vi.spyOn(kit, 'signVapidJwt').mockResolvedValue('jwt-token')
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

		const fetchMock: PushFetch = vi.fn(async (input) => {
			const url = String(input)
			if (url.endsWith('/ok')) return new Response(null, { status: 201 })
			if (url.endsWith('/gone')) return new Response(null, { status: 410 })
			throw new Error('network timeout')
		})

		try {
			const result = await notifyUser({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				previewText: 'Hello',
				url: '/agents/a1',
				vapidPublicKey: ' pub-key ',
				vapidPrivateKey: ' priv-key ',
				vapidSubject: ' mailto:ops@hare.test ',
				allowEndpoint: (endpoint) => endpoint.startsWith('https://'),
				fetch: fetchMock,
			})

			expect(result).toEqual({ delivered: 1, pruned: 1 })
			expect(deleteWhereMock).toHaveBeenCalledTimes(1)
			expect(fetchMock).toHaveBeenCalledTimes(3)
			expect(warnSpy).toHaveBeenCalledTimes(1)
		} finally {
			buildSpy.mockRestore()
			encryptSpy.mockRestore()
			jwtSpy.mockRestore()
			warnSpy.mockRestore()
		}
	})
})
