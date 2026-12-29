// Web Push operations: SSRF validation, subscription upsert, conflict protection, preferences, and unsubscribe.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { user } from '@hare/data/auth-schema'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi, pushEndpointProblem } from '../src'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

function toBase64Url(bytes: Uint8Array): string {
	let bin = ''
	for (const b of bytes) bin += String.fromCharCode(b)
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function generatePushKeys(): Promise<{ p256dh: string; auth: string }> {
	const pair = (await crypto.subtle.generateKey(
		{ name: 'ECDH', namedCurve: 'P-256' },
		true,
		['deriveBits'],
	)) as CryptoKeyPair
	const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
	const auth = crypto.getRandomValues(new Uint8Array(16))
	return { p256dh: toBase64Url(rawPub), auth: toBase64Url(auth) }
}

async function seedUser(suffix: string) {
	const id = `user-${suffix}-${crypto.randomUUID()}`
	await db.insert(user).values({ id, name: 'Push User', email: `${id}@example.test` })
	return id
}

function apiFor(userId: string) {
	return createApi({
		db,
		mode: 'hosted',
		vapidPublicKey: 'test-vapid-public-key',
		hareHosts: ['hare.example.com'],
		principal: async () => ({
			user: { id: userId, name: 'Push User', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}),
	})
}

describe('pushEndpointProblem', () => {
	it('rejects non-https, private/loopback hosts, and hare itself, while allowing public https endpoints', () => {
		expect(pushEndpointProblem('http://fcm.googleapis.com/fcm/send/1', { hareHosts: [] })).toMatch(
			/Invalid push endpoint/,
		)
		expect(pushEndpointProblem('https://127.0.0.1/push', { hareHosts: [] })).toMatch(
			/Invalid push endpoint/,
		)
		expect(
			pushEndpointProblem('https://hare.example.com/push', { hareHosts: ['hare.example.com'] }),
		).toBe('Push endpoint cannot be hare itself')
		expect(
			pushEndpointProblem('https://fcm.googleapis.com/fcm/send/abc', {
				hareHosts: ['hare.example.com'],
			}),
		).toBeNull()
	})
})

describe('push API operations', () => {
	it('subscribes, updates preferences, prevents cross-user takeover, and unsubscribes', async () => {
		const userA = await seedUser('a')
		const userB = await seedUser('b')
		const apiA = apiFor(userA)
		const apiB = apiFor(userB)
		const keys = await generatePushKeys()
		const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`

		const initialRes = await apiA.handle(new Request('https://hare.example.com/api/v1/push'))
		expect(initialRes.status).toBe(200)
		const initial = (await initialRes.json()) as {
			publicKey: string | null
			subscriptions: unknown[]
		}
		expect(initial.publicKey).toBe('test-vapid-public-key')
		expect(initial.subscriptions).toEqual([])

		const badKeysRes = await apiA.handle(
			new Request('https://hare.example.com/api/v1/push/subscriptions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint, p256dh: 'not-valid', auth: 'not-valid' }),
			}),
		)
		expect(badKeysRes.status).toBe(400)

		const subRes = await apiA.handle(
			new Request('https://hare.example.com/api/v1/push/subscriptions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint, ...keys }),
			}),
		)
		expect(subRes.status).toBe(200)
		const subBody = (await subRes.json()) as {
			subscriptions: Array<{ endpoint: string; enabled: boolean; preview: boolean }>
		}
		expect(subBody.subscriptions).toHaveLength(1)
		expect(subBody.subscriptions[0]).toMatchObject({
			endpoint,
			enabled: true,
			preview: true,
		})

		const hijackRes = await apiB.handle(
			new Request('https://hare.example.com/api/v1/push/subscriptions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint, ...keys }),
			}),
		)
		expect(hijackRes.status).toBe(409)

		const prefRes = await apiA.handle(
			new Request('https://hare.example.com/api/v1/push/preferences', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint, enabled: false, preview: false }),
			}),
		)
		expect(prefRes.status).toBe(200)
		const prefBody = (await prefRes.json()) as {
			subscriptions: Array<{ endpoint: string; enabled: boolean; preview: boolean }>
		}
		expect(prefBody.subscriptions[0]).toMatchObject({
			endpoint,
			enabled: false,
			preview: false,
		})

		const missingPrefRes = await apiB.handle(
			new Request('https://hare.example.com/api/v1/push/preferences', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint, enabled: true }),
			}),
		)
		expect(missingPrefRes.status).toBe(404)

		const unsubRes = await apiA.handle(
			new Request('https://hare.example.com/api/v1/push/subscriptions', {
				method: 'DELETE',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ endpoint }),
			}),
		)
		expect(unsubRes.status).toBe(200)
		const unsubBody = (await unsubRes.json()) as { subscriptions: unknown[] }
		expect(unsubBody.subscriptions).toEqual([])
	})
})
