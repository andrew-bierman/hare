// Server functions and TanStack Query options for org usage.
import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { requestCtx } from './agents.server'
import { UsageEntriesInput } from './billing-schema'
import { getOrgUsageSummary, listOrgLedgerEntries } from './usage.server'

export const getUsageSummary = createServerFn({ method: 'GET' }).handler(() =>
	getOrgUsageSummary(requestCtx()),
)

export const listLedgerEntries = createServerFn({ method: 'GET' })
	.validator(UsageEntriesInput)
	.handler(({ data }) => listOrgLedgerEntries({ ...requestCtx(), input: data }))

export const usageSummaryQuery = queryOptions({
	queryKey: ['usage', 'summary'],
	queryFn: () => getUsageSummary(),
})

export const ledgerEntriesQuery = (options: { page: number; pageSize: number }) =>
	queryOptions({
		queryKey: ['usage', 'ledger', options.page, options.pageSize],
		queryFn: () => listLedgerEntries({ data: options }),
	})
