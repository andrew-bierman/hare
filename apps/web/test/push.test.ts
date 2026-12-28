import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import {
	decryptPushPayload,
	deliverPushNotification,
	generatePushSubscriptionKeys,
	generateVapidKeys,
	type PushStatus,
} from '@hare/core'
import { createDb } from '@hare/data'
import { pushSubscriptions } from '@hare/data/schema'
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

describe('Web Push /api/v1/push operations', () => {
	it('requires authentication for every push endpoint', async () => {
		const subKeys = await generatePushSubscriptionKeys()
		const getRes = await exports.default.fetch(`${BASE}/api/v1/push`)
		expect(getRes.status).toBe(401)

		const postRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({
				endpoint: 'https://push.example.com/sub/unauth',
				p256dh: subKeys.p256dh,
				auth: subKeys.auth,
			}),
		})
		expect(postRes.status).toBe(401)

		const patchRes = await exports.default.fetch(`${BASE}/api/v1/push/preferences`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({ preview: true }),
		})
		expect(patchRes.status).toBe(401)

		const delRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'DELETE',
			headers: { 'content-type': 'application/json', origin: BASE },
			body: JSON.stringify({ endpoint: 'https://push.example.com/sub/unauth' }),
		})
		expect(delRes.status).toBe(401)
	})

	it('rejects SSRF endpoints and malformed subscription keys with 400', async () => {
		const alice = await signUp('push-ssrf@example.com')
		const keys = await generatePushSubscriptionKeys()

		for (const badEndpoint of [
			'http://push.example.com/sub/1',
			'https://127.0.0.1/sub/1',
			'https://169.254.169.254/latest/meta-data',
			'https://localhost/sub/1',
			'https://box.local/sub/1',
			'https://api.cloudflare.com/client/v4/user',
			`${BASE}/api/v1/me`,
		]) {
			const res = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
				method: 'POST',
				headers: authedHeaders(alice.headers, true),
				body: JSON.stringify({
					endpoint: badEndpoint,
					p256dh: keys.p256dh,
					auth: keys.auth,
				}),
			})
			expect(res.status, `expected 400 for ${badEndpoint}`).toBe(400)
		}

		const badKeyRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({
				endpoint: 'https://push.example.com/sub/bad-key',
				p256dh: 'bm90LWEtcDI1NmRoLWtleQ',
				auth: keys.auth,
			}),
		})
		expect(badKeyRes.status).toBe(400)

		const badAuthRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({
				endpoint: 'https://push.example.com/sub/bad-auth',
				p256dh: keys.p256dh,
				auth: 'dG9vLXNob3J0',
			}),
		})
		expect(badAuthRes.status).toBe(400)
	})

	it('isolates subscriptions strictly to their owner across read, subscribe, preference, and delete', async () => {
		const alice = await signUp('push-alice@example.com')
		const bob = await signUp('push-bob@example.com')
		const keys1 = await generatePushSubscriptionKeys()
		const keys2 = await generatePushSubscriptionKeys()
		const endpointA = `https://push.example.com/sub/${crypto.randomUUID()}`

		// Alice subscribes
		const subRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({
				endpoint: endpointA,
				p256dh: keys1.p256dh,
				auth: keys1.auth,
			}),
		})
		expect(subRes.status).toBe(200)
		const aliceInitial = await subRes.json<PushStatus>()
		expect(aliceInitial.subscriptions).toEqual([
			expect.objectContaining({
				endpoint: endpointA,
				enabled: true,
				preview: false,
			}),
		])

		// Bob cannot see Alice's subscription
		const bobStatusRes = await exports.default.fetch(`${BASE}/api/v1/push`, {
			headers: authedHeaders(bob.headers),
		})
		expect(bobStatusRes.status).toBe(200)
		expect((await bobStatusRes.json<PushStatus>()).subscriptions).toEqual([])

		// Bob cannot hijack/overwrite Alice's endpoint
		const bobHijackRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'POST',
			headers: authedHeaders(bob.headers, true),
			body: JSON.stringify({
				endpoint: endpointA,
				p256dh: keys2.p256dh,
				auth: keys2.auth,
			}),
		})
		expect(bobHijackRes.status).toBe(409)

		// Bob cannot mutate preferences on Alice's endpoint
		const bobPrefRes = await exports.default.fetch(`${BASE}/api/v1/push/preferences`, {
			method: 'PATCH',
			headers: authedHeaders(bob.headers, true),
			body: JSON.stringify({ endpoint: endpointA, preview: true, enabled: false }),
		})
		expect(bobPrefRes.status).toBe(404)

		// Bob cannot delete Alice's endpoint
		const bobDelRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'DELETE',
			headers: authedHeaders(bob.headers, true),
			body: JSON.stringify({ endpoint: endpointA }),
		})
		expect(bobDelRes.status).toBe(404)

		// Verify Alice's keys & preferences in D1 were untouched by Bob
		const [rowAfterBob] = await db
			.select()
			.from(pushSubscriptions)
			.where(eq(pushSubscriptions.endpoint, endpointA))
		expect(rowAfterBob?.userId).toBe(alice.user.id)
		expect(rowAfterBob?.p256dh).toBe(keys1.p256dh)
		expect(rowAfterBob?.enabled).toBe(true)
		expect(rowAfterBob?.preview).toBe(false)

		// Alice re-subscribing the same endpoint refreshes keys without duplicating the row
		const refreshRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'POST',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({
				endpoint: endpointA,
				p256dh: keys2.p256dh,
				auth: keys2.auth,
			}),
		})
		expect(refreshRes.status).toBe(200)
		expect((await refreshRes.json<PushStatus>()).subscriptions).toHaveLength(1)
		const [refreshedRow] = await db
			.select()
			.from(pushSubscriptions)
			.where(eq(pushSubscriptions.endpoint, endpointA))
		expect(refreshedRow?.p256dh).toBe(keys2.p256dh)

		// Alice toggles preview on, then unsubscribes
		const prefRes = await exports.default.fetch(`${BASE}/api/v1/push/preferences`, {
			method: 'PATCH',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ endpoint: endpointA, preview: true }),
		})
		expect(prefRes.status).toBe(200)
		expect((await prefRes.json<PushStatus>()).subscriptions[0]?.preview).toBe(true)

		const delRes = await exports.default.fetch(`${BASE}/api/v1/push/subscriptions`, {
			method: 'DELETE',
			headers: authedHeaders(alice.headers, true),
			body: JSON.stringify({ endpoint: endpointA }),
		})
		expect(delRes.status).toBe(200)
		expect((await delRes.json<PushStatus>()).subscriptions).toEqual([])
	})

	it('delivers encrypted payloads with no message content by default, includes preview when opted in, and prunes 404/410 subscriptions', async () => {
		const user = await signUp('push-delivery@example.com')
		const vapid = await generateVapidKeys()
		const defaultDevice = await generatePushSubscriptionKeys()
		const previewDevice = await generatePushSubscriptionKeys()
		const disabledDevice = await generatePushSubscriptionKeys()
		const goneDevice = await generatePushSubscriptionKeys()
		const notFoundDevice = await generatePushSubscriptionKeys()
		const transientFailDevice = await generatePushSubscriptionKeys()

		const epDefault = `https://push.example.com/sub/default-${crypto.randomUUID()}`
		const epPreview = `https://push.example.com/sub/preview-${crypto.randomUUID()}`
		const epDisabled = `https://push.example.com/sub/disabled-${crypto.randomUUID()}`
		const epGone = `https://push.example.com/sub/gone-${crypto.randomUUID()}`
		const epNotFound = `https://push.example.com/sub/notfound-${crypto.randomUUID()}`
		const epTransient = `https://push.example.com/sub/transient-${crypto.randomUUID()}`

		await db.insert(pushSubscriptions).values([
			{
				id: crypto.randomUUID(),
				userId: user.user.id,
				endpoint: epDefault,
				p256dh: defaultDevice.p256dh,
				auth: defaultDevice.auth,
				enabled: true,
				preview: false,
			},
			{
				id: crypto.randomUUID(),
				userId: user.user.id,
				endpoint: epPreview,
				p256dh: previewDevice.p256dh,
				auth: previewDevice.auth,
				enabled: true,
				preview: true,
			},
			{
				id: crypto.randomUUID(),
				userId: user.user.id,
				endpoint: epDisabled,
				p256dh: disabledDevice.p256dh,
				auth: disabledDevice.auth,
				enabled: false,
				preview: true,
			},
			{
				id: crypto.randomUUID(),
				userId: user.user.id,
				endpoint: epGone,
				p256dh: goneDevice.p256dh,
				auth: goneDevice.auth,
				enabled: true,
				preview: false,
			},
			{
				id: crypto.randomUUID(),
				userId: user.user.id,
				endpoint: epNotFound,
				p256dh: notFoundDevice.p256dh,
				auth: notFoundDevice.auth,
				enabled: true,
				preview: false,
			},
			{
				id: crypto.randomUUID(),
				userId: user.user.id,
				endpoint: epTransient,
				p256dh: transientFailDevice.p256dh,
				auth: transientFailDevice.auth,
				enabled: true,
				preview: false,
			},
		])

		const received = new Map<string, { headers: Headers; body: Uint8Array }>()
		const secretMessage =
			'Top secret background reply content that must never appear without opt-in.'

		const result = await deliverPushNotification({
			db,
			userId: user.user.id,
			title: 'Planner',
			previewText: secretMessage,
			url: '/chat/agent-42',
			vapidPublicKey: vapid.publicKey,
			vapidPrivateKey: vapid.privateKey,
			vapidSubject: BASE,
			fetch: async (input, init) => {
				const url = String(input)
				const raw = init?.body as Uint8Array
				received.set(url, {
					headers: new Headers(init?.headers),
					body: new Uint8Array(raw),
				})
				if (url === epGone) return new Response(null, { status: 410 })
				if (url === epNotFound) return new Response(null, { status: 404 })
				if (url === epTransient) return new Response(null, { status: 503 })
				return new Response(null, { status: 201 })
			},
		})

		expect(result).toEqual({ delivered: 2, pruned: 2 })
		expect(received.has(epDisabled)).toBe(false)

		// Default subscription decrypted payload contains ZERO message content
		const defaultReq = received.get(epDefault)!
		expect(defaultReq.headers.get('content-encoding')).toBe('aes128gcm')
		expect(defaultReq.headers.get('ttl')).toBe('86400')
		expect(defaultReq.headers.get('authorization')).toMatch(
			new RegExp(`^vapid t=[^,]+, k=${vapid.publicKey}$`),
		)
		const defaultPayload = JSON.parse(
			await decryptPushPayload({
				body: defaultReq.body,
				p256dh: defaultDevice.p256dh,
				auth: defaultDevice.auth,
				privateJwk: defaultDevice.privateJwk,
			}),
		) as Record<string, unknown>
		expect(defaultPayload).toEqual({ title: 'Planner', url: '/chat/agent-42' })
		expect(defaultPayload).not.toHaveProperty('body')

		// Opted-in subscription decrypted payload carries the preview
		const previewReq = received.get(epPreview)!
		const previewPayload = JSON.parse(
			await decryptPushPayload({
				body: previewReq.body,
				p256dh: previewDevice.p256dh,
				auth: previewDevice.auth,
				privateJwk: previewDevice.privateJwk,
			}),
		) as Record<string, unknown>
		expect(previewPayload).toEqual({
			title: 'Planner',
			body: secretMessage,
			url: '/chat/agent-42',
		})

		// 410 and 404 rows are pruned from D1; 503 transient failure and disabled rows remain
		const remaining = await db
			.select({ endpoint: pushSubscriptions.endpoint })
			.from(pushSubscriptions)
			.where(eq(pushSubscriptions.userId, user.user.id))
		const remainingEndpoints = remaining.map((r) => r.endpoint).sort()
		expect(remainingEndpoints).toEqual([epDefault, epDisabled, epPreview, epTransient].sort())
	})
})

describe('public/push-sw.js service worker handlers', () => {
	it('shows notifications without leaking body when absent and restricts notificationclick to same-origin paths', async () => {
		const listeners = new Map<string, (event: unknown) => void>()
		const shown: Array<{ title: string; options: Record<string, unknown> }> = []
		const opened: string[] = []
		const navigated: string[] = []
		let focused = 0

		const g = globalThis as Record<string, unknown>
		const prevAddEventListener = globalThis.addEventListener
		const prevRegistration = g.registration
		const prevClients = g.clients
		const prevLocation = g.location

		let windowClients: Array<{
			url: string
			focus: () => Promise<void>
			navigate: (url: string) => Promise<void>
		}> = []

		try {
			g.addEventListener = ((type: string, fn: (event: unknown) => void) => {
				listeners.set(type, fn)
			}) as unknown
			g.location = new URL(BASE)
			g.registration = {
				showNotification: async (title: string, options: Record<string, unknown>) => {
					shown.push({ title, options })
				},
			}
			g.clients = {
				matchAll: async () => windowClients,
				openWindow: async (url: string) => {
					opened.push(url)
				},
			}

			await import('../public/push-sw.js')

			const pushHandler = listeners.get('push')
			const clickHandler = listeners.get('notificationclick')
			expect(pushHandler).toBeTypeOf('function')
			expect(clickHandler).toBeTypeOf('function')

			let pending: Promise<unknown> = Promise.resolve()
			pushHandler!({
				data: { json: () => ({ title: 'Planner', url: '/chat/agent-9' }) },
				waitUntil: (p: Promise<unknown>) => {
					pending = p
				},
			})
			await pending
			expect(shown).toEqual([
				{
					title: 'Planner',
					options: {
						body: '',
						tag: 'hare:/chat/agent-9',
						data: { path: '/chat/agent-9' },
					},
				},
			])

			// External or protocol-relative URLs in payload are sanitized to '/'
			let closed = false
			clickHandler!({
				notification: {
					data: { url: 'https://evil.example/phish' },
					close: () => {
						closed = true
					},
				},
				waitUntil: (p: Promise<unknown>) => {
					pending = p
				},
			})
			await pending
			expect(closed).toBe(true)
			expect(opened).toEqual([`${BASE}/`])

			// Existing same-origin window client is focused and navigated instead of opening a new tab
			windowClients = [
				{
					url: `${BASE}/agents`,
					focus: async () => {
						focused++
					},
					navigate: async (url: string) => {
						navigated.push(url)
					},
				},
			]
			clickHandler!({
				notification: {
					data: { path: '/chat/agent-9' },
					close: () => undefined,
				},
				waitUntil: (p: Promise<unknown>) => {
					pending = p
				},
			})
			await pending
			expect(focused).toBe(1)
			expect(navigated).toEqual([`${BASE}/chat/agent-9`])
		} finally {
			g.addEventListener = prevAddEventListener
			g.registration = prevRegistration
			g.clients = prevClients
			g.location = prevLocation
		}
	})
})
