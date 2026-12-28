// Browser-side version check, update toast, draft flush, and stale-deploy recovery.
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { APP_BUILD_ID, isUpdateAvailable, RELOAD_STORAGE_KEY, shouldReload } from './app-version'

const UPDATE_TOAST_ID = 'hare-update'
const VERSION_CHECK_INTERVAL_MS = 5 * 60_000

const draftFlushers = new Set<() => void>()
const reloadBlockedListeners = new Set<() => void>()
let updatePending = false
let toastShown = false
let staleReloadBlocked = false

export function subscribeStaleReloadBlocked(listener: () => void): () => void {
	reloadBlockedListeners.add(listener)
	return () => {
		reloadBlockedListeners.delete(listener)
	}
}

export function isStaleReloadBlocked(): boolean {
	return staleReloadBlocked
}

function markStaleReloadBlocked(): void {
	if (staleReloadBlocked) return
	staleReloadBlocked = true
	for (const listener of reloadBlockedListeners) listener()
}

/** Register a synchronous callback that persists an in-progress draft before reload/navigation. */
export function registerDraftFlush(flush: () => void): () => void {
	draftFlushers.add(flush)
	return () => {
		draftFlushers.delete(flush)
	}
}

/** Flush all registered drafts synchronously before a hard reload or document navigation. */
function flushDrafts(): void {
	for (const flush of draftFlushers) {
		try {
			flush()
		} catch {
			// Don't let a storage failure block navigation or recovery.
		}
	}
}

/** True once a newer build has been detected on the server. */
export function isUpdatePending(): boolean {
	return updatePending
}

/** Mark that a newer build is live. */
function markUpdateAvailable(): void {
	updatePending = true
}

/** Flush drafts and perform a full document reload (or navigate to `href`). */
export function reloadApp(href?: string): void {
	flushDrafts()
	if (href) {
		window.location.assign(href)
		return
	}
	window.location.reload()
}

/** Show one persistent toast offering to reload for the new build. */
function showUpdateToast(): void {
	if (typeof window === 'undefined' || toastShown) return
	toastShown = true
	toast('A new version of Hare is available', {
		id: UPDATE_TOAST_ID,
		duration: Number.POSITIVE_INFINITY,
		action: {
			label: 'Reload',
			onClick: () => reloadApp(),
		},
	})
}

/**
 * Recover from a stale-deploy error (missing chunk or server function ID).
 * Reloads once per guard window; if the guard blocks a repeat reload, falls back to the update toast.
 */
export function handleStaleDeployError(href?: string): boolean {
	if (typeof window === 'undefined') return false
	markUpdateAvailable()
	const now = Date.now()
	let last = 0
	try {
		last = Number(sessionStorage.getItem(RELOAD_STORAGE_KEY) ?? 0)
	} catch {
		last = 0
	}
	if (!shouldReload(now, last)) {
		markStaleReloadBlocked()
		showUpdateToast()
		return false
	}
	try {
		sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now))
	} catch {
		// Still attempt the single reload if sessionStorage is unavailable.
	}
	reloadApp(href)
	return true
}

/** Install the global `vite:preloadError` listener once. Returns an unsubscribe function. */
export function installStaleDeployListeners(): () => void {
	if (typeof window === 'undefined') return () => {}
	const onPreloadError = (event: Event) => {
		if (handleStaleDeployError()) {
			event.preventDefault()
		}
	}
	window.addEventListener('vite:preloadError', onPreloadError)
	return () => window.removeEventListener('vite:preloadError', onPreloadError)
}

/**
 * Poll `/api/version` on focus/visibilitychange and every 5 minutes.
 * Shows a single persistent toast when a newer build is deployed without tearing down live chats.
 */
export function useAppVersionCheck(): void {
	const { data } = useQuery<{ build?: string } | null>({
		queryKey: ['app-version'],
		queryFn: async () => {
			const response = await fetch('/api/version', { cache: 'no-store' })
			if (!response.ok) return null
			return (await response.json()) as { build?: string }
		},
		staleTime: 60_000,
		refetchInterval: VERSION_CHECK_INTERVAL_MS,
		refetchOnWindowFocus: true,
		retry: false,
	})

	useEffect(() => {
		if (!isUpdateAvailable(data?.build, APP_BUILD_ID)) return
		markUpdateAvailable()
		showUpdateToast()
	}, [data?.build])
}
