// Web Push delivery against D1 `push_subscriptions`. Shared by HareChat (`hare-agents`) and `@hare/core`.
import { buildPushPayload, encryptPushPayload, signVapidJwt } from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import type { Db } from './index'
import { pushSubscriptions } from './schema'

export type PushFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface PushDeliveryResult {
	delivered: number
	pruned: number
}

/**
 * Sends a Web Push notification to every enabled subscription owned by `userId`.
 * Expired endpoints (HTTP 404 or 410 from the push service) are pruned from D1 immediately.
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
		.select()
		.from(pushSubscriptions)
		.where(and(eq(pushSubscriptions.userId, options.userId), eq(pushSubscriptions.enabled, true)))
	if (rows.length === 0) return { delivered: 0, pruned: 0 }
	const send = options.fetch ?? fetch
	let delivered = 0
	let pruned = 0
	for (const row of rows) {
		if (options.allowEndpoint && !options.allowEndpoint(row.endpoint)) {
			continue
		}
		try {
			const payload = buildPushPayload({
				title: options.title,
				previewText: options.previewText,
				previewEnabled: row.preview,
				url: options.url,
			})
			const { body, headers } = await encryptPushPayload({
				p256dh: row.p256dh,
				auth: row.auth,
				payload,
			})
			const audience = new URL(row.endpoint).origin
			const jwt = await signVapidJwt({
				publicKeyB64: options.vapidPublicKey,
				privateKeyB64: options.vapidPrivateKey,
				audience,
				subject: options.vapidSubject,
			})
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
				await options.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, row.id))
				pruned++
			} else if (response.ok) {
				delivered++
			}
		} catch (error) {
			console.warn(`Web Push delivery failed for subscription ${row.id}`, error)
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
