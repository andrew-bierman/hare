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

	it('delivers to every subscription at once and signs one VAPID token per push service origin', async () => {
		const deleteWhereMock = vi.fn(async () => {})
		const rows = [
			{
				id: 'sub-a',
				endpoint: 'https://push.example/a',
				p256dh: 'p1',
				auth: 'a1',
				preview: true,
			},
			{
				id: 'sub-b',
				endpoint: 'https://push.example/b',
				p256dh: 'p2',
				auth: 'a2',
				preview: true,
			},
			{
				id: 'sub-c',
				endpoint: 'https://push.example/c',
				p256dh: 'p3',
				auth: 'a3',
				preview: false,
			},
			{
				id: 'sub-d',
				endpoint: 'https://other.example/d',
				p256dh: 'p4',
				auth: 'a4',
				preview: false,
			},
		]

		const fakeDb = {
			select: () => ({
				from: () => ({
					where: () => Promise.resolve(rows),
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

		let inFlight = 0
		let maxInFlight = 0
		const fetchMock: PushFetch = vi.fn(async () => {
			inFlight += 1
			maxInFlight = Math.max(maxInFlight, inFlight)
			await new Promise((resolve) => setTimeout(resolve, 5))
			inFlight -= 1
			return new Response(null, { status: 201 })
		})

		try {
			const result = await deliverPushNotification({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				previewText: 'Hello',
				url: '/agents/a1',
				vapidPublicKey: 'pub-key',
				vapidPrivateKey: 'priv-key',
				vapidSubject: 'mailto:ops@hare.test',
				fetch: fetchMock,
			})

			expect(result).toEqual({ delivered: 4, pruned: 0 })
			expect(fetchMock).toHaveBeenCalledTimes(4)
			// Every subscription is contacted at the same time instead of one after the other.
			expect(maxInFlight).toBe(4)
			// One token per push service origin (push.example, other.example), not one per subscription.
			expect(jwtSpy).toHaveBeenCalledTimes(2)
			expect(jwtSpy.mock.calls.map(([call]) => call.audience).sort()).toEqual([
				'https://other.example',
				'https://push.example',
			])
			// One payload per preview flag, not one per subscription.
			expect(buildSpy).toHaveBeenCalledTimes(2)
			expect(deleteWhereMock).not.toHaveBeenCalled()
		} finally {
			buildSpy.mockRestore()
			encryptSpy.mockRestore()
			jwtSpy.mockRestore()
		}
	})

	it('never has more than a bounded number of push deliveries in flight', async () => {
		const rows = Array.from({ length: 20 }, (_unused, index) => ({
			id: `sub-${index}`,
			endpoint: `https://push.example/${index}`,
			p256dh: 'p1',
			auth: 'a1',
			preview: false,
		}))

		const fakeDb = {
			select: () => ({
				from: () => ({
					where: () => Promise.resolve(rows),
				}),
			}),
			delete: () => ({
				where: vi.fn(() => Promise.resolve()),
			}),
		} as unknown as Db

		const encryptSpy = vi.spyOn(kit, 'encryptPushPayload').mockResolvedValue({
			body: new Uint8Array([1, 2, 3]),
			headers: { 'Content-Encoding': 'aes128gcm' },
		})
		const jwtSpy = vi.spyOn(kit, 'signVapidJwt').mockResolvedValue('jwt-token')

		let inFlight = 0
		let maxInFlight = 0
		const fetchMock: PushFetch = vi.fn(async () => {
			inFlight += 1
			maxInFlight = Math.max(maxInFlight, inFlight)
			await new Promise((resolve) => setTimeout(resolve, 1))
			inFlight -= 1
			return new Response(null, { status: 201 })
		})

		try {
			const result = await deliverPushNotification({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				vapidPublicKey: 'pub-key',
				vapidPrivateKey: 'priv-key',
				vapidSubject: 'mailto:ops@hare.test',
				fetch: fetchMock,
			})

			expect(result).toEqual({ delivered: 20, pruned: 0 })
			expect(fetchMock).toHaveBeenCalledTimes(20)
			expect(maxInFlight).toBeGreaterThan(1)
			expect(maxInFlight).toBeLessThanOrEqual(8)
		} finally {
			encryptSpy.mockRestore()
			jwtSpy.mockRestore()
		}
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

	it('coalesces multiple 404/410 expired subscriptions into a single D1 delete', async () => {
		const deleteWhereMock = vi.fn(() => Promise.resolve())
		const rows = [
			{
				id: 'sub-gone-1',
				endpoint: 'https://push.example/gone1',
				p256dh: 'p1',
				auth: 'a1',
				preview: false,
			},
			{
				id: 'sub-gone-2',
				endpoint: 'https://push.example/gone2',
				p256dh: 'p2',
				auth: 'a2',
				preview: false,
			},
			{
				id: 'sub-gone-3',
				endpoint: 'https://push.example/gone3',
				p256dh: 'p3',
				auth: 'a3',
				preview: false,
			},
		]
		const fakeDb = {
			select: () => ({
				from: () => ({
					where: () => Promise.resolve(rows),
				}),
			}),
			delete: () => ({
				where: deleteWhereMock,
			}),
		} as unknown as Db

		const encryptSpy = vi.spyOn(kit, 'encryptPushPayload').mockResolvedValue({
			body: new Uint8Array([1, 2, 3]),
			headers: { 'Content-Encoding': 'aes128gcm' },
		})
		const jwtSpy = vi.spyOn(kit, 'signVapidJwt').mockResolvedValue('jwt-token')
		const fetchMock: PushFetch = vi.fn((input) =>
			Promise.resolve(new Response(null, { status: String(input).endsWith('gone1') ? 404 : 410 })),
		)

		try {
			const result = await deliverPushNotification({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				vapidPublicKey: 'pub-key',
				vapidPrivateKey: 'priv-key',
				vapidSubject: 'mailto:ops@hare.test',
				fetch: fetchMock,
			})
			expect(result).toEqual({ delivered: 0, pruned: 3 })
			expect(deleteWhereMock).toHaveBeenCalledTimes(1)
		} finally {
			encryptSpy.mockRestore()
			jwtSpy.mockRestore()
		}
	})

	it('projects only required delivery columns and chunks expired prunes beyond 90 IDs', async () => {
		const rows = Array.from({ length: 95 }, (_unused, index) => ({
			id: `sub-gone-${index}`,
			endpoint: `https://push.example/gone/${index}`,
			p256dh: 'p1',
			auth: 'a1',
			preview: false,
		}))
		const selectMock = vi.fn((_columns?: Record<string, unknown>) => ({
			from: () => ({
				where: () => Promise.resolve(rows),
			}),
		}))
		const deleteWhereMock = vi.fn(() => Promise.resolve())
		const fakeDb = {
			select: selectMock,
			delete: () => ({
				where: deleteWhereMock,
			}),
		} as unknown as Db

		const encryptSpy = vi.spyOn(kit, 'encryptPushPayload').mockResolvedValue({
			body: new Uint8Array([1, 2, 3]),
			headers: { 'Content-Encoding': 'aes128gcm' },
		})
		const jwtSpy = vi.spyOn(kit, 'signVapidJwt').mockResolvedValue('jwt-token')
		const fetchMock: PushFetch = vi.fn(() => Promise.resolve(new Response(null, { status: 410 })))

		try {
			const result = await deliverPushNotification({
				db: fakeDb,
				userId: 'user-1',
				title: 'Done',
				vapidPublicKey: 'pub-key',
				vapidPrivateKey: 'priv-key',
				vapidSubject: 'mailto:ops@hare.test',
				fetch: fetchMock,
			})
			expect(result).toEqual({ delivered: 0, pruned: 95 })
			expect(selectMock).toHaveBeenCalledTimes(1)
			const selectedColumns = Object.keys(selectMock.mock.calls[0]?.[0] ?? {}).sort()
			expect(selectedColumns).toEqual(['auth', 'endpoint', 'id', 'p256dh', 'preview'])
			// 95 expired subscriptions split into two <=90-param D1 IN deletes.
			expect(deleteWhereMock).toHaveBeenCalledTimes(2)
		} finally {
			encryptSpy.mockRestore()
			jwtSpy.mockRestore()
		}
	})
})
