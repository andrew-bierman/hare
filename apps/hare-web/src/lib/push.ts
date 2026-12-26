// Browser-side Web Push helpers: register the service worker and subscribe via PushManager.
// Server state lives in @hare/core push operations (`/api/v1/push*`).
import { apiClient, unwrap } from './api-client'

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function urlBase64ToUint8Array(value: string): Uint8Array {
	const padding = '='.repeat((4 - (value.length % 4)) % 4)
	const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/')
	const raw = atob(base64)
	return Uint8Array.from(raw, (char) => char.charCodeAt(0))
}

export function isBrowserPushSupported(): boolean {
	return (
		typeof window !== 'undefined' &&
		'serviceWorker' in navigator &&
		'PushManager' in window &&
		'Notification' in window
	)
}

export async function registerPushWorker(): Promise<ServiceWorkerRegistration> {
	if (!isBrowserPushSupported()) {
		throw new Error('This browser does not support push notifications.')
	}
	const existing = await navigator.serviceWorker.getRegistration('/')
	if (!existing) {
		await navigator.serviceWorker.register('/push-sw.js', {
			scope: '/',
			updateViaCache: 'none',
		})
	}
	return navigator.serviceWorker.ready
}

export async function getBrowserPushEndpoint(): Promise<string | null> {
	if (!isBrowserPushSupported()) return null
	const registration = await navigator.serviceWorker.getRegistration('/')
	if (!registration) return null
	const subscription = await registration.pushManager.getSubscription()
	return subscription?.endpoint ?? null
}

export async function getPushStatus() {
	return unwrap(await (await apiClient()).v1.push.get())
}

/**
 * Subscribes this browser for the signed-in member. Call it only when none of their subscriptions is this
 * browser's: one found here is then another member's, whose endpoint the server refuses to hand over. It is
 * replaced, which also ends that member's notifications on this browser.
 */
export async function subscribeToPush(options: {
	registration: ServiceWorkerRegistration
	publicKey: string
}): Promise<{ endpoint: string; p256dh: string; auth: string }> {
	const existing = await options.registration.pushManager.getSubscription()
	await existing?.unsubscribe()
	const subscription = await options.registration.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: urlBase64ToUint8Array(options.publicKey) as BufferSource,
	})
	const p256dhKey = subscription.getKey('p256dh')
	const authKey = subscription.getKey('auth')
	if (!p256dhKey || !authKey) {
		throw new Error('Browser did not return Web Push encryption keys.')
	}
	const payload = {
		endpoint: subscription.endpoint,
		p256dh: bytesToBase64Url(new Uint8Array(p256dhKey)),
		auth: bytesToBase64Url(new Uint8Array(authKey)),
	}
	unwrap(await (await apiClient()).v1.push.subscriptions.post(payload))
	return payload
}

export async function unsubscribeFromPush(endpoint: string) {
	if (isBrowserPushSupported()) {
		const registration = await navigator.serviceWorker.getRegistration('/')
		const local = await registration?.pushManager.getSubscription()
		if (local && local.endpoint === endpoint) {
			await local.unsubscribe()
		}
	}
	return unwrap(await (await apiClient()).v1.push.subscriptions.delete({ endpoint }))
}

/**
 * Stops this browser's notifications once its member has signed out, since the next person may not be them.
 * The server drops the subscription when its next push is answered with 410 Gone.
 */
export async function endBrowserPush() {
	try {
		if (!isBrowserPushSupported()) return
		const registration = await navigator.serviceWorker.getRegistration('/')
		const subscription = await registration?.pushManager.getSubscription()
		await subscription?.unsubscribe()
	} catch (error) {
		// The member is signed out already, so finish that whatever the browser says.
		console.error('Could not end push notifications on this browser', error)
	}
}

export async function setPushPreference(input: {
	endpoint?: string
	enabled?: boolean
	preview?: boolean
}) {
	return unwrap(await (await apiClient()).v1.push.preferences.patch(input))
}
