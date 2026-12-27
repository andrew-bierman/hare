// Browser-side Web Push helpers: register the service worker and subscribe via PushManager.
// Server state lives in @hare/core push operations (`/api/v1/push*`).
import { apiClient, unwrap } from './api-client'
import type { PushEnvironment } from './push-onboarding'

/** Query keys for the push status and this browser's endpoint, shared by the panel and the prompt. */
export const pushStatusQueryKey = ['push', 'status'] as const
export const pushBrowserEndpointQueryKey = ['push', 'browser-endpoint'] as const

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function urlBase64ToUint8Array(value: string): Uint8Array {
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

/** True on iOS and iPadOS; iPadOS reports itself as a Mac, so the touch points give it away. */
export function isIosBrowser(): boolean {
	if (typeof navigator === 'undefined') return false
	if (/iP(hone|ad|od)/.test(navigator.userAgent)) return true
	return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

/** True when the page runs as an installed app rather than a browser tab. */
export function isStandaloneApp(): boolean {
	if (typeof window === 'undefined') return false
	return window.matchMedia?.('(display-mode: standalone)').matches === true
}

/** Reads the browser's push capabilities for the onboarding state. */
export function detectPushEnvironment(options: {
	configured: boolean
	subscribed: boolean
}): PushEnvironment {
	const supported = isBrowserPushSupported()
	return {
		configured: options.configured,
		supported,
		standalone: isStandaloneApp(),
		ios: isIosBrowser(),
		permission: supported ? Notification.permission : 'unsupported',
		subscribed: options.subscribed,
	}
}

/**
 * Registers this device for push. It has to run inside a user gesture: browsers only grant the
 * notification permission from a click, never on page load.
 */
export async function enablePushOnThisDevice(publicKey: string): Promise<void> {
	const permission = await Notification.requestPermission()
	if (permission !== 'granted') {
		throw new Error('Notification permission was not granted.')
	}
	const registration = await registerPushWorker()
	await subscribeToPush({ registration, publicKey })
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

export async function subscribeToPush(options: {
	registration: ServiceWorkerRegistration
	publicKey: string
}): Promise<{ endpoint: string; p256dh: string; auth: string }> {
	const existing = await options.registration.pushManager.getSubscription()
	const subscription =
		existing ??
		(await options.registration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: urlBase64ToUint8Array(options.publicKey) as BufferSource,
		}))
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

export async function setPushPreference(input: {
	endpoint?: string
	enabled?: boolean
	preview?: boolean
}) {
	return unwrap(await (await apiClient()).v1.push.preferences.patch(input))
}

/** Sends one test notification to this user's own subscriptions. */
export async function sendTestPush(): Promise<{
	targeted: number
	delivered: number
	pruned: number
}> {
	return unwrap(await (await apiClient()).v1.push.test.post())
}
