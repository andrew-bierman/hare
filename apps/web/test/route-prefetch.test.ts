import { onlineManager, QueryClient, queryOptions } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prefetchOnClient } from '../src/lib/route-prefetch'

let queryClient: QueryClient

beforeEach(() => {
	queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
})

afterEach(() => {
	onlineManager.setOnline(true)
	queryClient.clear()
})

const greeting = (queryFn: () => Promise<string>) =>
	queryOptions({ queryKey: ['greeting'] as const, queryFn })

describe('prefetchOnClient', () => {
	it('fetches nothing on the server, which it tells by the missing window', async () => {
		const queryFn = vi.fn(async () => 'hello')
		const query = greeting(queryFn)
		await prefetchOnClient({ queryClient, query, isServer: true })
		vi.stubGlobal('window', undefined)
		try {
			await prefetchOnClient({ queryClient, query })
		} finally {
			vi.unstubAllGlobals()
		}
		expect(queryFn).not.toHaveBeenCalled()
		expect(queryClient.getQueryCache().getAll()).toEqual([])
	})

	it('has the data in the cache once it resolves in the browser', async () => {
		const query = greeting(async () => 'hello')
		await prefetchOnClient({ queryClient, query, isServer: false })
		expect(queryClient.getQueryData(query.queryKey)).toBe('hello')
	})

	it('does not fetch again while the data is fresh', async () => {
		const queryFn = vi.fn(async () => 'hello')
		const query = greeting(queryFn)
		await prefetchOnClient({ queryClient, query, isServer: false })
		await prefetchOnClient({ queryClient, query, isServer: false })
		expect(queryFn).toHaveBeenCalledTimes(1)
	})

	it('resolves when the request fails and leaves the error for the page', async () => {
		const queryFn = vi.fn(async (): Promise<string> => {
			throw new Error('It broke.')
		})
		const query = greeting(queryFn)
		await prefetchOnClient({ queryClient, query, isServer: false })
		// The page asks again by itself, so the navigation does not wait for retries.
		expect(queryFn).toHaveBeenCalledTimes(1)
		expect(queryClient.getQueryState(query.queryKey)).toMatchObject({
			status: 'error',
			error: new Error('It broke.'),
		})
	})

	it('refreshes stale data without waiting for it', async () => {
		let answer: (value: string) => void = () => {}
		const query = greeting(
			() =>
				new Promise<string>((resolve) => {
					answer = resolve
				}),
		)
		queryClient.setQueryData(query.queryKey, 'old', { updatedAt: 1 })
		await prefetchOnClient({ queryClient, query, isServer: false })
		expect(queryClient.getQueryData(query.queryKey)).toBe('old')
		expect(queryClient.getQueryState(query.queryKey)?.fetchStatus).toBe('fetching')
		answer('new')
		await vi.waitFor(() => expect(queryClient.getQueryData(query.queryKey)).toBe('new'))
	})

	it('resolves at once while offline', async () => {
		const queryFn = vi.fn(async () => 'hello')
		onlineManager.setOnline(false)
		await prefetchOnClient({ queryClient, query: greeting(queryFn), isServer: false })
		expect(queryFn).not.toHaveBeenCalled()
	})
})
