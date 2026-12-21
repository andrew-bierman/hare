import { QueryClient } from '@tanstack/react-query'
import { createRouter } from '@tanstack/react-router'
import { ErrorPage, NotFoundPage, PendingPage } from './components/route-fallbacks'
import { installStaleDeployListeners, isUpdatePending, reloadApp } from './lib/app-version-client'
import { routeTree } from './routeTree.gen'

if (typeof window !== 'undefined') {
	installStaleDeployListeners()
}

export function getRouter() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
	const router = createRouter({
		routeTree,
		context: { queryClient },
		scrollRestoration: true,
		defaultPreload: 'intent',
		defaultNotFoundComponent: NotFoundPage,
		defaultErrorComponent: ErrorPage,
		defaultPendingComponent: PendingPage,
		defaultPendingMs: 300,
		defaultPendingMinMs: 200,
	})
	if (typeof window !== 'undefined') {
		// Once a newer deploy is known, turn the next navigation into a full document load so the
		// browser fetches the new bundle and never hits a stale chunk or server-function ID.
		router.subscribe('onBeforeNavigate', ({ toLocation, hrefChanged }) => {
			if (!isUpdatePending() || !hrefChanged) return
			reloadApp(toLocation.href)
		})
	}
	return router
}

declare module '@tanstack/react-router' {
	interface Register {
		router: ReturnType<typeof getRouter>
	}
}
