// Fills the query cache from a route loader, so a page opened from a link renders with its data.
import {
	type DefaultError,
	type FetchQueryOptions,
	onlineManager,
	type QueryClient,
	type QueryKey,
} from '@tanstack/react-query'

/**
 * Prefetches one query for a route loader, in the browser only: a full page load still fetches from
 * the page itself. Never throws, because the page itself shows a failed load and offers Try again.
 */
export async function prefetchOnClient<
	TQueryFnData,
	TError = DefaultError,
	TData = TQueryFnData,
	TQueryKey extends QueryKey = QueryKey,
>(options: {
	queryClient: QueryClient
	query: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey>
	isServer?: boolean
}): Promise<void> {
	const { queryClient, query, isServer = typeof window === 'undefined' } = options
	// Offline, a fetch waits for the connection, and the navigation would wait with it.
	if (isServer || !onlineManager.isOnline()) return
	// Data the page can already show is left to the page, which refreshes it with its own retries.
	// A prefetch is not retried, and a page that opened during one would share its one attempt.
	if (queryClient.getQueryData(query.queryKey) !== undefined) return
	await queryClient.prefetchQuery(query)
}
