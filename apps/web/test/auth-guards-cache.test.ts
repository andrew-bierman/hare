import { describe, expect, it, vi } from 'vitest'
import type { Auth } from '../src/lib/auth'

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

async function loadGetAuth() {
	vi.resetModules()
	const { getAuth } = await import('../src/lib/auth-guards')
	return getAuth
}

describe('getAuth cache', () => {
	it('replaces an instance whose $context never settled (aborted first request)', async () => {
		const getAuth = await loadGetAuth()
		const first = { $context: deferred<unknown>().promise } as unknown as Auth
		const second = { $context: Promise.resolve({}) } as unknown as Auth
		const factory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)

		expect(getAuth(factory)).toBe(first)
		// The first request ended before init settled: reusing `first` would make every
		// later request await a promise that can never settle.
		expect(getAuth(factory)).toBe(second)
		expect(factory).toHaveBeenCalledTimes(2)
	})

	it('reuses an instance once $context has settled', async () => {
		const getAuth = await loadGetAuth()
		const first = { $context: Promise.resolve({}) } as unknown as Auth
		const factory = vi.fn().mockReturnValue(first)

		expect(getAuth(factory)).toBe(first)
		await Promise.resolve()
		await Promise.resolve()
		expect(getAuth(factory)).toBe(first)
		expect(factory).toHaveBeenCalledTimes(1)
	})

	it('replaces an instance whose $context rejected', async () => {
		const getAuth = await loadGetAuth()
		const first = { $context: Promise.reject(new Error('init failed')) } as unknown as Auth
		const second = { $context: Promise.resolve({}) } as unknown as Auth
		const factory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)

		expect(getAuth(factory)).toBe(first)
		await Promise.resolve()
		await Promise.resolve()
		expect(getAuth(factory)).toBe(second)
		expect(factory).toHaveBeenCalledTimes(2)
	})
})
