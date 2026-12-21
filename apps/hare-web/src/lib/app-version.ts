// Shared helpers for detecting deploys and stale client bundles (safe in both Worker and browser).

export const APP_BUILD_ID = typeof __HARE_BUILD__ === 'string' ? __HARE_BUILD__ : 'dev'
export const STALE_HEADER = 'x-hare-stale'
export const RELOAD_STORAGE_KEY = 'hare:chunk-reload'
/** Minimum time between automatic reloads after a stale-deploy error. */
export const RELOAD_GUARD_MS = 60_000

const DYNAMIC_IMPORT_MESSAGES = [
	'Failed to fetch dynamically imported module',
	'error loading dynamically imported module',
	'Importing a module script failed',
]

// Exact error messages emitted by TanStack Start's generated getServerFnById() and
// createStartHandler() when a tab calls a server function ID removed by a newer deploy.
const STALE_SERVER_FN_MESSAGES = [
	'Server function info not found for ',
	'Server function module not resolved for ',
	'Server function module export not resolved for serverFn ID:',
	'Invalid server action param for serverFnId',
]

/** True when the server reports a different non-empty build ID than this tab loaded. */
export function isUpdateAvailable(
	serverBuild: string | null | undefined,
	currentBuild: string = APP_BUILD_ID,
): boolean {
	return Boolean(serverBuild) && serverBuild !== currentBuild
}

/** True when enough time has passed since the last automatic reload to allow another one. */
export function shouldReload(
	now: number,
	last: number,
	guardMs: number = RELOAD_GUARD_MS,
): boolean {
	if (!Number.isFinite(last) || last <= 0) return true
	return now - last >= guardMs
}

/** True when text contains a TanStack Start missing/unknown server-function signature. */
export function isStaleServerFnMessage(text: string): boolean {
	return STALE_SERVER_FN_MESSAGES.some((pattern) => text.includes(pattern))
}

function getErrorMessage(error: unknown): string {
	if (typeof error === 'string') return error
	if (error instanceof Error) return error.message
	if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string')
		return error.message
	return ''
}

function getErrorStatus(error: unknown): number | undefined {
	if (!error || typeof error !== 'object') return undefined
	if ('status' in error && typeof error.status === 'number') return error.status
	return undefined
}

function hasStaleHeader(error: unknown): boolean {
	if (!error || typeof error !== 'object' || !('headers' in error)) return false
	const headers = error.headers
	if (
		headers &&
		typeof headers === 'object' &&
		'get' in headers &&
		typeof headers.get === 'function'
	)
		return headers.get(STALE_HEADER) === '1'
	return false
}

/**
 * True when an error looks like a chunk load failure or a server-function call
 * from a tab opened before the latest deploy.
 */
export function isStaleDeployError(error: unknown): boolean {
	if (!error) return false
	if (hasStaleHeader(error)) return true
	const message = getErrorMessage(error)
	if (DYNAMIC_IMPORT_MESSAGES.some((pattern) => message.includes(pattern))) return true
	if (isStaleServerFnMessage(message)) return true
	const status = getErrorStatus(error)
	if (
		(status === 404 || status === 410 || status === 500) &&
		/(?:server function|serverFn)/i.test(message)
	) {
		return true
	}
	return false
}
