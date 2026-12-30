// Web Push delivery against D1 `push_subscriptions`. Shared by HareChat (`hare-agents`) and `@hare/core`.
import { buildPushPayload, encryptPushPayload, signVapidJwt } from '@hare/kit'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './index'
import { pushSubscriptions } from './schema'

export type PushFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface PushDeliveryResult {
	delivered: number
	pruned: number
}

/**
 * How many subscriptions are contacted at once. A push service answers in hundreds of milliseconds, so
 * contacting them one after another makes the last device wait for every earlier one; a member rarely
 * has more subscriptions than this, and the cap keeps a large account from flooding the push services.
 */
const MAX_CONCURRENT_DELIVERIES = 8

/** Maximum IDs per D1 `IN (...)` delete statement (D1 caps bound params at 100). */
const EXPIRED_PRUNE_CHUNK = 90

/** Runs `task` over `items` with at most `limit` of them in flight. `task` must not reject. */
async function runWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	task: (item: T) => Promise<void>,
): Promise<void> {
	let nextIndex = 0
	const worker = async () => {
		while (nextIndex < items.length) {
			const item = items[nextIndex++]
			await task(item)
		}
	}
	const workers = Math.min(Math.max(limit, 1), items.length)
	await Promise.all(Array.from({ length: workers }, worker))
}

/**
 * Sends a Web Push notification to every enabled subscription owned by `userId`.
 * Expired endpoints (HTTP 404 or 410 from the push service) are pruned from D1 immediately.
 *
 * The subscriptions are contacted concurrently, and the work that does not depend on the subscriber
 * (the payload, and the VAPID token, which is bound to the push service origin rather than to the
 * endpoint) is done once and shared.
 */
export async function deliverPushNotification(options: {
	db: Db
	userId: string
	title: string
	previewText?: string | null
	url?: string
	vapidPublicKey: string
	vapidPrivateKey: string
	vapidSubject: string
	allowEndpoint?: (endpoint: string) => boolean
	fetch?: PushFetch
}): Promise<PushDeliveryResult> {
	const rows = await options.db
		.select({
			id: pushSubscriptions.id,
			endpoint: pushSubscriptions.endpoint,
			p256dh: pushSubscriptions.p256dh,
			auth: pushSubscriptions.auth,
			preview: pushSubscriptions.preview,
		})
		.from(pushSubscriptions)
		.where(and(eq(pushSubscriptions.userId, options.userId), eq(pushSubscriptions.enabled, true)))
	const targets = options.allowEndpoint
		? rows.filter((row) => options.allowEndpoint!(row.endpoint))
		: rows
	if (targets.length === 0) return { delivered: 0, pruned: 0 }
	const send = options.fetch ?? fetch
	// The payload only depends on whether the subscriber asked for a preview, so it is built once per flag.
	const payloads = new Map<boolean, string>()
	const payloadFor = (preview: boolean): string => {
		const cached = payloads.get(preview)
		if (cached !== undefined) return cached
		const payload = buildPushPayload({
			title: options.title,
			previewText: options.previewText,
			previewEnabled: preview,
			url: options.url,
		})
		payloads.set(preview, payload)
		return payload
	}
	// A VAPID token is valid for the push service origin it names, so every subscription on that origin
	// shares one signature instead of signing the same token again for each device.
	const tokens = new Map<string, Promise<string>>()
	const tokenFor = (audience: string): Promise<string> => {
		const cached = tokens.get(audience)
		if (cached) return cached
		const pending = signVapidJwt({
			publicKeyB64: options.vapidPublicKey,
			privateKeyB64: options.vapidPrivateKey,
			audience,
			subject: options.vapidSubject,
		})
		tokens.set(audience, pending)
		// A failed signature is not kept: the next delivery to that origin tries again.
		void pending.catch(() => {
			if (tokens.get(audience) === pending) tokens.delete(audience)
		})
		return pending
	}

	let delivered = 0
	const expiredIds: string[] = []
	const deliver = async (row: (typeof rows)[number]) => {
		try {
			const payload = payloadFor(row.preview)
			const audience = new URL(row.endpoint).origin
			// Payload encryption (ECDH/HKDF/AES-GCM) and VAPID signing (ECDSA) are independent WebCrypto ops.
			const [{ body, headers }, jwt] = await Promise.all([
				encryptPushPayload({
					p256dh: row.p256dh,
					auth: row.auth,
					payload,
				}),
				tokenFor(audience),
			])
			const response = await send(row.endpoint, {
				method: 'POST',
				headers: {
					...headers,
					Authorization: `vapid t=${jwt}, k=${options.vapidPublicKey}`,
					TTL: '86400',
				},
				body: body as unknown as BodyInit,
			})
			if (response.status === 404 || response.status === 410) {
				expiredIds.push(row.id)
			} else if (response.ok) {
				delivered++
			}
		} catch (error) {
			console.warn(`Web Push delivery failed for subscription ${row.id}`, error)
		}
	}
	await runWithConcurrency(targets, MAX_CONCURRENT_DELIVERIES, deliver)
	let pruned = 0
	if (expiredIds.length === 1) {
		try {
			await options.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, expiredIds[0]))
			pruned = 1
		} catch (error) {
			console.warn(`Web Push expired subscription prune failed for ${expiredIds[0]}`, error)
		}
	} else if (expiredIds.length > 1) {
		for (let i = 0; i < expiredIds.length; i += EXPIRED_PRUNE_CHUNK) {
			const chunk = expiredIds.slice(i, i + EXPIRED_PRUNE_CHUNK)
			try {
				await options.db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, chunk))
				pruned += chunk.length
			} catch (error) {
				console.warn('Web Push expired subscription batch prune failed', error)
			}
		}
	}
	return { delivered, pruned }
}

/**
 * Single entry point for notifying a user when a background turn finishes with no connected client.
 * Returns `{ delivered: 0, pruned: 0 }` when VAPID keys are not configured.
 */
export async function notifyUser(options: {
	db: Db
	userId: string
	title: string
	previewText?: string | null
	url?: string
	vapidPublicKey?: string
	vapidPrivateKey?: string
	vapidSubject?: string
	allowEndpoint?: (endpoint: string) => boolean
	fetch?: PushFetch
}): Promise<PushDeliveryResult> {
	const publicKey = options.vapidPublicKey?.trim()
	const privateKey = options.vapidPrivateKey?.trim()
	const subject = options.vapidSubject?.trim()
	if (!publicKey || !privateKey || !subject) {
		return { delivered: 0, pruned: 0 }
	}
	return deliverPushNotification({
		db: options.db,
		userId: options.userId,
		title: options.title,
		previewText: options.previewText,
		url: options.url,
		vapidPublicKey: publicKey,
		vapidPrivateKey: privateKey,
		vapidSubject: subject,
		allowEndpoint: options.allowEndpoint,
		fetch: options.fetch,
	})
}
