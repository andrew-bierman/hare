// Hare service worker: an offline shell and push notifications. It never caches API, MCP, or auth
// responses, so a stale deploy or a signed-out tab can never resurrect old data.

// One worker controls a scope, so this one has to handle pushes as well.
importScripts('/push-sw.js')

const CACHE = 'hare-pwa-v1'
const OFFLINE_URL = '/offline.html'

self.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.add(OFFLINE_URL))
			.then(() => self.skipWaiting()),
	)
})

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys()
			await Promise.all(
				keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)),
			)
			await self.clients.claim()
		})(),
	)
})

self.addEventListener('fetch', (event) => {
	const { request } = event
	if (request.method !== 'GET') return
	const url = new URL(request.url)
	if (url.origin !== self.location.origin) return
	// Never intercept API, MCP, or auth traffic: those must always hit the network
	// so sessions, tokens, and live agent state stay fresh.
	if (
		url.pathname === '/api' ||
		url.pathname.startsWith('/api/') ||
		url.pathname === '/mcp' ||
		url.pathname.startsWith('/mcp/') ||
		url.pathname.startsWith('/agents/') ||
		url.pathname.startsWith('/_serverFn') ||
		url.pathname.startsWith('/invite/') ||
		url.pathname.startsWith('/sign-in') ||
		url.pathname.startsWith('/auth/')
	) {
		return
	}
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request).catch(async () => {
				const cached = await caches.match(OFFLINE_URL)
				return cached ?? Response.error()
			}),
		)
	}
	// Non-navigation requests fall through to the network untouched: hashed
	// chunks are handled by the app's own stale-chunk reload logic.
})
