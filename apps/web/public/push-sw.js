// Web Push service worker for hare-web. Kept standalone at /push-sw.js so it can be registered
// directly or imported via `importScripts('/push-sw.js')` by the PWA service worker (`/sw.js`).
// Payloads are JSON: { title, body?, url?, tag? }. `body` is present only when the user opted in
// to message previews; by default notifications contain zero message content.

function resolveSafePath(rawUrl) {
	if (typeof rawUrl === 'string' && rawUrl.startsWith('/') && !rawUrl.startsWith('//')) {
		return rawUrl
	}
	return '/'
}

self.addEventListener('push', (event) => {
	let data = {}
	if (event.data) {
		try {
			const parsed = event.data.json()
			if (parsed && typeof parsed === 'object') data = parsed
		} catch {
			data = {}
		}
	}
	const title = typeof data.title === 'string' && data.title.length > 0 ? data.title : 'Hare'
	const body = typeof data.body === 'string' ? data.body : ''
	const path = resolveSafePath(data.url)
	const tag =
		typeof data.tag === 'string' && data.tag.length > 0
			? data.tag
			: path !== '/'
				? `hare:${path}`
				: 'hare-push'
	event.waitUntil(
		self.registration.showNotification(title, {
			body,
			tag,
			data: { path },
		}),
	)
})

self.addEventListener('notificationclick', (event) => {
	event.notification.close()
	const path = resolveSafePath(event.notification.data?.path ?? event.notification.data?.url)
	const targetUrl = new URL(path, self.location.origin).href
	event.waitUntil(
		self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
			for (const client of clients) {
				if (client.url.startsWith(self.location.origin) && 'focus' in client) {
					await client.focus()
					if ('navigate' in client) await client.navigate(targetUrl)
					return
				}
			}
			await self.clients.openWindow(targetUrl)
		}),
	)
})
