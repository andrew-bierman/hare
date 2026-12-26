// Web Push in the browser: the worker that shows notifications, and whose notifications a shared browser gets.
import type { Page } from '@playwright/test'
import { BASE_URL, expect, isSignInPage, openSidebar, test } from './fixtures'
import { claimMember } from './seed'

// Signing out ends the session mid-page, so requests that were in flight come back 401.
// The default headless shell refuses every notification; full Chromium, also headless, shows them.
test.use({ allowConsoleErrors: true, channel: 'chromium' })

test('the PWA service worker shows a push', async ({ page, context }) => {
	await context.grantPermissions(['notifications'], { origin: BASE_URL })
	const cdp = await context.newCDPSession(page)
	const registrationId = new Promise<string>((resolve) =>
		cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
			const active = versions.find(
				(v) => v.scriptURL === `${BASE_URL}/sw.js` && v.status === 'activated',
			)
			if (active) resolve(active.registrationId)
		}),
	)
	await cdp.send('ServiceWorker.enable')
	await page.goto('/sign-in')
	// The app registers it only in production builds.
	await page.evaluate(async () => {
		await navigator.serviceWorker.register('/sw.js', { scope: '/' })
		await navigator.serviceWorker.ready
	})
	await cdp.send('ServiceWorker.deliverPushMessage', {
		origin: BASE_URL,
		registrationId: await registrationId,
		data: JSON.stringify({ title: 'Planner', body: 'Done', url: '/chat/agent-9' }),
	})
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const registration = await navigator.serviceWorker.ready
				const shown = await registration.getNotifications()
				return shown.map(({ title, body }) => ({ title, body }))
			}),
		)
		.toEqual([{ title: 'Planner', body: 'Done' }])
})

/** Stands in for the browser's push service, which test browsers do not have. Its state survives a reload. */
async function fakePushService(page: Page) {
	await page.addInitScript(() => {
		const KEY = 'test-push-subscription'
		const encode = (bytes: ArrayBuffer | Uint8Array) =>
			btoa(String.fromCharCode(...new Uint8Array(bytes)))
		const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer
		type Saved = { endpoint: string; p256dh: string; auth: string }
		const subscription = (saved: Saved) => ({
			endpoint: saved.endpoint,
			getKey: (name: 'p256dh' | 'auth') => decode(saved[name]),
			unsubscribe: async () => {
				localStorage.removeItem(KEY)
				return true
			},
		})
		const read = () => {
			const saved = localStorage.getItem(KEY)
			return saved ? subscription(JSON.parse(saved) as Saved) : null
		}
		Object.assign(PushManager.prototype, {
			getSubscription: async () => read(),
			subscribe: async () => {
				if (!localStorage.getItem(KEY)) {
					const pair = await crypto.subtle.generateKey(
						{ name: 'ECDH', namedCurve: 'P-256' },
						true,
						['deriveBits'],
					)
					const saved: Saved = {
						endpoint: `https://push.example.com/sub/${crypto.randomUUID()}`,
						p256dh: encode(await crypto.subtle.exportKey('raw', pair.publicKey)),
						auth: encode(crypto.getRandomValues(new Uint8Array(16))),
					}
					localStorage.setItem(KEY, JSON.stringify(saved))
				}
				return read()
			},
		})
		Notification.requestPermission = async () => 'granted'
	})
	// The E2E server has no VAPID keys, and the card stays hidden without one.
	await page.route('**/api/v1/push', async (route) => {
		const response = await route.fetch()
		if (!response.ok()) return route.fulfill({ response })
		const status = (await response.json()) as Record<string, unknown>
		return route.fulfill({ response, json: { ...status, publicKey: 'BAAA' } })
	})
	return {
		endpoint: () =>
			page.evaluate(() => {
				const saved = localStorage.getItem('test-push-subscription')
				return saved ? (JSON.parse(saved) as { endpoint: string }).endpoint : null
			}),
	}
}

const enableButton = (page: Page) => page.getByRole('button', { name: 'Enable push notifications' })
const enabledSwitch = (page: Page) =>
	page.getByRole('switch', { name: 'Enable push notifications on this device' })

test("signing out stops the member's notifications on this browser", async ({
	page,
	member,
	isMobile,
}) => {
	const push = await fakePushService(page)
	await page.goto('/usage')
	await enableButton(page).click()
	await expect(enabledSwitch(page)).toBeChecked()
	expect(await push.endpoint()).not.toBeNull()

	await openSidebar(page, isMobile)
	await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
	await page.getByRole('menuitem', { name: 'Sign out' }).click()
	await expect(page).toHaveURL(isSignInPage)
	expect(await push.endpoint()).toBeNull()
})

test('a member can turn notifications on where an expired session left another on', async ({
	page,
	context,
	member,
}) => {
	const push = await fakePushService(page)
	await page.goto('/usage')
	await enableButton(page).click()
	await expect(enabledSwitch(page)).toBeChecked()
	const first = await push.endpoint()

	// The first member never signed out: the browser just has someone else's session now.
	const next = await claimMember()
	expect(next.user.email).not.toBe(member.user.email)
	await context.addCookies([next.cookie])
	await page.goto('/usage')
	await enableButton(page).click()
	await expect(enabledSwitch(page)).toBeChecked()
	// A new address, so what is sent to the first member no longer arrives here.
	expect(await push.endpoint()).not.toBe(first)
})
