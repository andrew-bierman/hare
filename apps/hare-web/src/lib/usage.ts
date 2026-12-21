// Server functions and TanStack Query options for org usage.
import { isTimeZone } from '@hare/kit/browser'
import { queryOptions } from '@tanstack/react-query'
import { createIsomorphicFn, createServerFn } from '@tanstack/react-start'
import { requestCtx } from './agents.server'
import { SetOrgTimezoneInput, UsageEntriesInput, UsageSummaryInput } from './billing-schema'
import {
	getOrgDailySpend,
	getOrgUsageSummary,
	listOrgLedgerEntries,
	updateOrgTimezone,
} from './usage.server'

/** The browser's IANA timezone, or undefined when unavailable (e.g. SSR). */
export function browserTimeZone(): string | undefined {
	if (typeof window === 'undefined') return undefined
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
	return tz && isTimeZone(tz) ? tz : undefined
}

export const getUsageSummaryServerFn = createServerFn({ method: 'GET' })
	.validator(UsageSummaryInput.optional())
	.handler(({ data }) => getOrgUsageSummary({ ...requestCtx(), input: data }))

export const getUsageSummary = createIsomorphicFn()
	.server((args?: { data?: { detectedTimezone?: string } }) =>
		getOrgUsageSummary({ ...requestCtx(), input: args?.data }),
	)
	.client((args?: { data?: { detectedTimezone?: string } }) => getUsageSummaryServerFn(args))

export const saveOrgTimezone = createServerFn({ method: 'POST' })
	.validator(SetOrgTimezoneInput)
	.handler(({ data }) => updateOrgTimezone({ ...requestCtx(), input: data }))

export const getDailySpendServerFn = createServerFn({ method: 'GET' }).handler(() =>
	getOrgDailySpend(requestCtx()),
)

export const getDailySpend = createIsomorphicFn()
	.server(() => getOrgDailySpend(requestCtx()))
	.client(() => getDailySpendServerFn())

export const listLedgerEntries = createServerFn({ method: 'GET' })
	.validator(UsageEntriesInput)
	.handler(({ data }) => listOrgLedgerEntries({ ...requestCtx(), input: data }))

export const usageSummaryQuery = queryOptions({
	queryKey: ['usage', 'summary'],
	queryFn: () => {
		const detectedTimezone = browserTimeZone()
		return getUsageSummary({ data: detectedTimezone ? { detectedTimezone } : undefined })
	},
})

export const dailySpendQuery = queryOptions({
	queryKey: ['usage', 'daily-spend'],
	queryFn: () => getDailySpend(),
})

export const ledgerEntriesQuery = (options: { page: number; pageSize: number }) =>
	queryOptions({
		queryKey: ['usage', 'ledger', options.page, options.pageSize],
		queryFn: () => listLedgerEntries({ data: options }),
	})
