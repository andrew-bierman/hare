// Browser-safe TanStack Query options and Eden API calls for org usage.
import type { SetOrgTimezoneInput } from '@hare/core/schemas'
import { isTimeZone } from '@hare/kit/browser'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

/** The browser's IANA timezone, or undefined when unavailable (e.g. SSR). */
export function browserTimeZone(): string | undefined {
	if (typeof window === 'undefined') return undefined
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
	return tz && isTimeZone(tz) ? tz : undefined
}

export const usageSummaryQuery = (orgId: string) =>
	queryOptions({
		queryKey: ['usage', orgId, 'summary'] as const,
		queryFn: async () => {
			const detectedTimezone = browserTimeZone()
			return unwrap(
				await (await apiClient()).v1.orgs({ orgId }).usage.get({
					query: detectedTimezone ? { detectedTimezone } : {},
				}),
			)
		},
		enabled: Boolean(orgId),
	})

export const dailySpendQuery = (orgId: string) =>
	queryOptions({
		queryKey: ['usage', orgId, 'daily-spend'] as const,
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).usage.daily.get({ query: {} })),
		enabled: Boolean(orgId),
	})

export const USAGE_LEDGER_PAGE_SIZE = 25

export const ledgerEntriesQuery = (orgId: string, options: { page: number; pageSize: number }) =>
	queryOptions({
		queryKey: ['usage', orgId, 'ledger', options.page, options.pageSize] as const,
		queryFn: async () =>
			unwrap(
				await (await apiClient()).v1.orgs({ orgId }).usage.ledger.get({
					query: { page: options.page, pageSize: options.pageSize },
				}),
			),
		enabled: Boolean(orgId),
		// Paging keeps the old rows until the new page arrives, but never shows another org's.
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey[1] === orgId ? previous : undefined,
	})

export async function saveOrgTimezoneRequest(orgId: string, input: SetOrgTimezoneInput) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).usage.timezone.patch(input))
}
