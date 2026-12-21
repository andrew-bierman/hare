import { QueryClient } from '@tanstack/react-query'
import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

// A deploy replaces the hashed route chunks, so a tab opened before it 404s when it lazy-loads a
// route. Reload once to pick up the new build; the timestamp stops a loop if the chunk is really gone.
if (typeof window !== 'undefined') {
	window.addEventListener('vite:preloadError', (event) => {
		const last = Number(sessionStorage.getItem('hare:chunk-reload') ?? 0)
		if (Date.now() - last < 10_000) return
		event.preventDefault()
		sessionStorage.setItem('hare:chunk-reload', String(Date.now()))
		window.location.reload()
	})
}

export function getRouter() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
	return createRouter({
		routeTree,
		context: { queryClient },
		scrollRestoration: true,
		defaultPreload: 'intent',
	})
}

declare module '@tanstack/react-router' {
	interface Register {
		router: ReturnType<typeof getRouter>
	}
}
