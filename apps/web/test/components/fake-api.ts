// The fake `/api`. It goes in before any app module loads, because the Better Auth client keeps
// the `fetch` that existed when it was created.
import type { ApiRoute } from './fixture'

const realFetch = window.fetch.bind(window)
let routes: ApiRoute[] = []
const requests: string[] = []

window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
	const request = new Request(input, init)
	const url = new URL(request.url)
	if (!url.pathname.startsWith('/api/')) return realFetch(input, init)
	const line = `${request.method} ${url.pathname}${url.search}`
	requests.push(line)
	const match = routes.find(([pattern]) => pattern.test(line))
	const body = match ? match[1] : { message: `No fixture response for ${line}` }
	return Promise.resolve(Response.json(body, { status: match ? (match[2] ?? 200) : 404 }))
}) as typeof fetch

export function fakeApi(next: ApiRoute[]) {
	routes = next
	requests.length = 0
}

export function apiRequests() {
	return [...requests]
}
