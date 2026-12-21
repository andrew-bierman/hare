// Server functions and TanStack Query options for platform admin.
import { queryOptions } from '@tanstack/react-query'
import { createIsomorphicFn, createServerFn } from '@tanstack/react-start'
import {
	adminGrantCredits,
	adminSetOrgCaps,
	adminSetOrgSuspended,
	adminSetOrgVoice,
	checkIsPlatformAdmin,
	listAdminOrgs,
	listAdminReconcileRuns,
} from './admin.server'
import { requestCtx } from './agents.server'
import {
	GrantCreditsInput,
	SetOrgCapsInput,
	SetOrgSuspendedInput,
	SetOrgVoiceInput,
} from './billing-schema'

export const getIsPlatformAdminServerFn = createServerFn({ method: 'GET' }).handler(() =>
	checkIsPlatformAdmin(requestCtx()),
)

export const getIsPlatformAdmin = createIsomorphicFn()
	.server(() => checkIsPlatformAdmin(requestCtx()))
	.client(() => getIsPlatformAdminServerFn())

export const getAdminOrgs = createServerFn({ method: 'GET' }).handler(() =>
	listAdminOrgs(requestCtx()),
)

export const getAdminReconcileRuns = createServerFn({ method: 'GET' }).handler(() =>
	listAdminReconcileRuns(requestCtx()),
)

export const grantOrgCredits = createServerFn({ method: 'POST' })
	.validator(GrantCreditsInput)
	.handler(({ data }) => adminGrantCredits({ ...requestCtx(), input: data }))

export const setOrgCaps = createServerFn({ method: 'POST' })
	.validator(SetOrgCapsInput)
	.handler(({ data }) => adminSetOrgCaps({ ...requestCtx(), input: data }))

export const setOrgSuspended = createServerFn({ method: 'POST' })
	.validator(SetOrgSuspendedInput)
	.handler(({ data }) => adminSetOrgSuspended({ ...requestCtx(), input: data }))

export const setOrgVoice = createServerFn({ method: 'POST' })
	.validator(SetOrgVoiceInput)
	.handler(({ data }) => adminSetOrgVoice({ ...requestCtx(), input: data }))

export const isPlatformAdminQuery = queryOptions({
	queryKey: ['admin', 'me'],
	queryFn: () => getIsPlatformAdmin(),
	staleTime: 60_000,
})

export const adminOrgsQuery = queryOptions({
	queryKey: ['admin', 'orgs'],
	queryFn: () => getAdminOrgs(),
})

export const adminReconcileRunsQuery = queryOptions({
	queryKey: ['admin', 'reconcile-runs'],
	queryFn: () => getAdminReconcileRuns(),
})
