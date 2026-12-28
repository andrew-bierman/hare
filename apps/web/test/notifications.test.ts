import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { notificationPreferences, pushDevices } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function authedHeaders(cookieHeaders: Headers, withBody = false): Headers {
	const headers = new Headers(cookieHeaders)
	headers.set('origin', BASE)
	if (withBody) headers.set('content-type', 'application/json')
	return headers
}

describe('APNs notification endpoints', () => {
	it('requires authentication for every device and preference endpoint', async () => {
		const token = 'a'.repeat(64)
		const bodies: Record<string, unknown> = {
			'POST /api/v1/me/push-devices': { token, platform: 'ios' },
			'DELETE /api/v1/me/push-devices': { token },
			'PUT /api/v1/me/notification-preferences': { runCompleted: false },
		}
		for (const [method, path] of [
			['GET', '/api/v1/me/push-devices'],
			['POST', '/api/v1/me/push-devices'],
			['DELETE', '/api/v1/me/push-devices'],
			['GET', '/api/v1/me/notification-preferences'],
			['PUT', '/api/v1/me/notification-preferences'],
		] as const) {
			const res = await exports.default.fetch(`${BASE}${path}`, {
				method,
				headers: { 'content-type': 'application/json', origin: BASE },
				body: method === 'GET' ? undefined : JSON.stringify(bodies[`${method} ${path}`]),
			})
			expect(res.status, `${method} ${path}`).toBe(401)
		}
	})

	it('registers, refreshes, lists, and unregisters a device for its owner only', async () => {
		const alice = await signUp('apns-alice@example.com')
		const bob = await signUp('apns-bob@example.com')
		const token = 'a'.repeat(64)

		const emptyRes = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			headers: authedHeaders(alice.headers),
		})
		expect(emptyRes.status).toBe(200)
		expect(await emptyRes.json()).toEqual({ devices: [] })

		const registerRes = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ token, platform: 'ios' }),
		})
		expect(registerRes.status).toBe(200)
		const registered = await registerRes.json<{
			id: string
			token: string
			platform: string
		}>()
		expect(registered).toMatchObject({ token, platform: 'ios' })
		expect(typeof registered.id).toBe('string')

		const bobList = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			headers: authedHeaders(bob.headers),
		})
		expect(bobList.status).toBe(200)
		expect(await bobList.json()).toEqual({ devices: [] })

		const hijack = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'POST',
			headers: authedHeaders(bob.headers, true),
			body: JSON.stringify({ token, platform: 'macos' }),
		})
		expect(hijack.status).toBe(409)

		const [row] = await db.select().from(pushDevices).where(eq(pushDevices.token, token))
		expect(row?.userId).toBe(alice.user.id)
		expect(row?.platform).toBe('ios')

		// Same owner refreshing the token updates the platform instead of duplicating the row.
		const refresh = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ token, platform: 'watchos' }),
		})
		expect(refresh.status).toBe(200)
		expect((await refresh.json<{ id: string; platform: string }>()).id).toBe(registered.id)

		const listRes = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			headers: authedHeaders(alice.headers),
		})
		expect(listRes.status).toBe(200)
		const listed = await listRes.json<{ devices: Array<{ token: string; platform: string }> }>()
		expect(listed.devices).toHaveLength(1)
		expect(listed.devices[0]).toMatchObject({ token, platform: 'watchos' })

		// Bob cannot remove Alice's device.
		const bobDelete = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'DELETE',
			headers: authedHeaders(bob.headers, true),
			body: JSON.stringify({ token }),
		})
		expect(bobDelete.status).toBe(404)
		expect(await db.select().from(pushDevices).where(eq(pushDevices.token, token))).toHaveLength(1)

		const deleteRes = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'DELETE',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ token }),
		})
		expect(deleteRes.status).toBe(200)
		expect(await deleteRes.json()).toEqual({ deleted: true })
		expect(await db.select().from(pushDevices).where(eq(pushDevices.token, token))).toHaveLength(0)
	})

	it('validates device platforms and tokens without echoing the token', async () => {
		const alice = await signUp('apns-validation@example.com')
		const invalidPlatform = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ token: 'b'.repeat(64), platform: 'android' }),
		})
		expect(invalidPlatform.status).toBe(400)

		const secretToken = `secret-${'c'.repeat(40)}`
		const tooLong = await exports.default.fetch(`${BASE}/api/v1/me/push-devices`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ token: secretToken.repeat(100), platform: 'ios' }),
		})
		expect(tooLong.status).toBe(400)
		expect(await tooLong.text()).not.toContain(secretToken)
	})

	it('defaults notification preferences and persists scoped partial updates', async () => {
		const alice = await signUp('prefs-alice@example.com')
		const bob = await signUp('prefs-bob@example.com')

		const initial = await exports.default.fetch(`${BASE}/api/v1/me/notification-preferences`, {
			headers: authedHeaders(alice.headers),
		})
		expect(initial.status).toBe(200)
		expect(await initial.json()).toEqual({
			runCompleted: true,
			approvalRequired: true,
			scheduledTaskFailed: true,
			quietHoursEnabled: false,
		})

		const update = await exports.default.fetch(`${BASE}/api/v1/me/notification-preferences`, {
			method: 'PUT',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({
				runCompleted: false,
				scheduledTaskFailed: false,
				quietHoursEnabled: true,
			}),
		})
		expect(update.status).toBe(200)
		expect(await update.json()).toEqual({
			runCompleted: false,
			approvalRequired: true,
			scheduledTaskFailed: false,
			quietHoursEnabled: true,
		})

		const fetched = await exports.default.fetch(`${BASE}/api/v1/me/notification-preferences`, {
			headers: authedHeaders(alice.headers),
		})
		expect(await fetched.json()).toEqual({
			runCompleted: false,
			approvalRequired: true,
			scheduledTaskFailed: false,
			quietHoursEnabled: true,
		})

		// Bob's preferences stay at the defaults.
		const bobInitial = await exports.default.fetch(`${BASE}/api/v1/me/notification-preferences`, {
			headers: authedHeaders(bob.headers),
		})
		expect(await bobInitial.json()).toEqual({
			runCompleted: true,
			approvalRequired: true,
			scheduledTaskFailed: true,
			quietHoursEnabled: false,
		})

		const [row] = await db
			.select()
			.from(notificationPreferences)
			.where(eq(notificationPreferences.userId, alice.user.id))
		expect(row).toMatchObject({
			runCompleted: false,
			approvalRequired: true,
			scheduledTaskFailed: false,
			quietHoursEnabled: true,
		})
	})
})
