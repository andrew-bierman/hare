// PWA registration: production only, so dev HMR and the stale-chunk reload
// logic in app-version-client.ts stay the single source of truth for reloads.
import { useEffect } from 'react'

export function registerPwa(): void {
	if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
	if (import.meta.env.DEV) return
	// updateViaCache 'none' so a new deploy's sw.js is picked up immediately,
	// matching the app's own stale-chunk reload behaviour.
	navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
		// Registration failure must never break the app.
	})
}

export function usePwaRegistration(): void {
	useEffect(() => {
		registerPwa()
	}, [])
}
