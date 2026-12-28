import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import {
	APP_BUILD_ID,
	isStaleDeployError,
	isStaleServerFnMessage,
	isUpdateAvailable,
	RELOAD_GUARD_MS,
	shouldReload,
	STALE_HEADER,
} from '../src/lib/app-version'

describe('app version helpers', () => {
	it('compares the server build id against the current tab build id', () => {
		expect(isUpdateAvailable('new-sha', 'old-sha')).toBe(true)
		expect(isUpdateAvailable('same-sha', 'same-sha')).toBe(false)
		expect(isUpdateAvailable('', 'old-sha')).toBe(false)
		expect(isUpdateAvailable(null, 'old-sha')).toBe(false)
		expect(isUpdateAvailable(undefined, 'old-sha')).toBe(false)
	})

	it('guards automatic reloads to once per guard window', () => {
		const now = 1_000_000
		expect(shouldReload(now, 0)).toBe(true)
		expect(shouldReload(now, Number.NaN)).toBe(true)
		expect(shouldReload(now, now - RELOAD_GUARD_MS + 1)).toBe(false)
		expect(shouldReload(now, now - RELOAD_GUARD_MS)).toBe(true)
		expect(shouldReload(now, now - 10_000, 10_000)).toBe(true)
		expect(shouldReload(now, now - 9_999, 10_000)).toBe(false)
	})

	it('detects TanStack Start missing server-function signatures', () => {
		expect(isStaleServerFnMessage('Server function info not found for abc123')).toBe(true)
		expect(isStaleServerFnMessage('Server function module not resolved for abc123')).toBe(true)
		expect(
			isStaleServerFnMessage('Server function module export not resolved for serverFn ID: abc123'),
		).toBe(true)
		expect(isStaleServerFnMessage('Invalid server action param for serverFnId')).toBe(true)
		expect(isStaleServerFnMessage('Internal Server Error')).toBe(false)
	})

	it('detects stale-deploy errors across chunk, server-fn, and header shapes', () => {
		expect(isStaleDeployError(new Error('Failed to fetch dynamically imported module /x.js'))).toBe(
			true,
		)
		expect(isStaleDeployError(new TypeError('error loading dynamically imported module'))).toBe(
			true,
		)
		expect(isStaleDeployError('Importing a module script failed.')).toBe(true)
		expect(isStaleDeployError(new Error('Server function info not found for old_id'))).toBe(true)
		expect(isStaleDeployError({ status: 404, message: 'Unknown server function id' })).toBe(true)
		expect(isStaleDeployError({ status: 500, message: 'Missing serverFn handler' })).toBe(true)
		expect(
			isStaleDeployError(new Response('gone', { status: 410, headers: { [STALE_HEADER]: '1' } })),
		).toBe(true)

		expect(isStaleDeployError(new Error('Network offline'))).toBe(false)
		expect(isStaleDeployError({ status: 404, message: 'Agent not found' })).toBe(false)
		expect(isStaleDeployError({ status: 500, message: 'Database error' })).toBe(false)
		expect(isStaleDeployError(null)).toBe(false)
	})
})

describe('GET /api/version', () => {
	it('returns the current build id with Cache-Control: no-store', async () => {
		const res = await exports.default.fetch('https://hare.test/api/version')
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(await res.json<{ build: string }>()).toEqual({ build: APP_BUILD_ID })
	})
})
