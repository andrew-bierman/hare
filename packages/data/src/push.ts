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

/** One subscription to deliver to, with the keys needed to encrypt for it. */
export interface PushSubscriptionTarget {
	/** Subscription row id, so a dead endpoint can be pruned. */
	id: string
	endpoint: string
	p256dh: string
	auth: string
	/** Whether this subscription opted into message previews. */
	preview: boolean
}

/** Removes push subscriptions the push service rejected (HTTP 404 or 410). */
export async function prunePushSubscriptions(
	db: Db,
	subscriptionIds: readonly string[],
): Promise<void> {
	if (subscriptionIds.length === 0) return
	await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, [...subscriptionIds]))
}

/**
 * Loads the enabled push subscriptions of one user by id, with the keys needed to encrypt for
 * them. The keys come from D1, never from the caller, so a delivery request cannot introduce an
 * endpoint or a key of its own.
 */
export async function loadPushSubscriptionTargets(options: {
	db: Db
	userId: string
	subscriptionIds: readonly string[]
}): Promise<PushSubscriptionTarget[]> {
	if (options.subscriptionIds.length === 0) return []
	const rows = await options.db
		.select()
		.from(pushSubscriptions)
		.where(
			and(
				eq(pushSubscriptions.userId, options.userId),
				eq(pushSubscriptions.enabled, true),
				inArray(pushSubscriptions.id, [...options.subscriptionIds]),
			),
		)
	return rows.map((row) => ({
		id: row.id,
		endpoint: row.endpoint,
		p256dh: row.p256dh,
		auth: row.auth,
		preview: row.preview,
	}))
}

/**
 * Encrypts and sends one Web Push notification per subscription.
 *
 * The caller picks the subscriptions, so the target set is decided by the caller (a signed-in
 * user's own devices) and never by anything in the request body. Expired endpoints (HTTP 404 or
 * 410 from the push service) are pruned through the `prune` callback.
 */
export async function deliverPushToSubscriptions(options: {
	subscriptions: readonly PushSubscriptionTarget[]
	title: string
	previewText?: string | null
	/** Overrides each subscription's own preview opt-in (a test push always shows its body). */
	previewEnabled?: boolean
	url?: string
	vapidPublicKey: string
	vapidPrivateKey: string
	vapidSubject: string
	allowEndpoint?: (endpoint: string) => boolean
	prune?: (subscriptionId: string) => Promise<void>
	fetch?: PushFetch
}): Promise<PushDeliveryResult> {
	const send = options.fetch ?? fetch
	let delivered = 0
	let pruned = 0
	for (const row of options.subscriptions) {
		if (options.allowEndpoint && !options.allowEndpoint(row.endpoint)) {
			continue
		}
		try {
			const payload = buildPushPayload({
				title: options.title,
				previewText: options.previewText,
				previewEnabled: options.previewEnabled ?? row.preview,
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
				await options.prune?.(row.id)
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
	return deliverPushToSubscriptions({
		subscriptions: rows.map((row) => ({
			id: row.id,
			endpoint: row.endpoint,
			p256dh: row.p256dh,
			auth: row.auth,
			preview: row.preview,
		})),
		title: options.title,
		previewText: options.previewText,
		url: options.url,
		vapidPublicKey: options.vapidPublicKey,
		vapidPrivateKey: options.vapidPrivateKey,
		vapidSubject: options.vapidSubject,
		allowEndpoint: options.allowEndpoint,
		prune: async (subscriptionId) => {
			await options.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, subscriptionId))
		},
		fetch: options.fetch,
	})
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
