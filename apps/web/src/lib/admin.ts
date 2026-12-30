// Browser-safe TanStack Query options and Eden API calls for platform admin.
import type {
	GrantCreditsBody,
	SetOrgCapsBody,
	SetOrgSuspendedBody,
	SetOrgVoiceBody,
} from '@hare/core/schemas'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export async function getIsPlatformAdmin(): Promise<boolean> {
	const res = unwrap(await (await apiClient()).v1.admin.me.get())
	return res.isPlatformAdmin
}

export const isPlatformAdminQuery = queryOptions({
	queryKey: ['admin', 'me'] as const,
	queryFn: getIsPlatformAdmin,
	staleTime: 5 * 60_000,
})

export const adminOrgsQuery = queryOptions({
	queryKey: ['admin', 'orgs'] as const,
	queryFn: async () => unwrap(await (await apiClient()).v1.admin.orgs.get()),
})

export const adminReconcileRunsQuery = queryOptions({
	queryKey: ['admin', 'reconcile-runs'] as const,
	queryFn: async () => unwrap(await (await apiClient()).v1.admin['reconcile-runs'].get()),
})

export const emailSignInSettingsQuery = queryOptions({
	queryKey: ['admin', 'email-sign-in'] as const,
	queryFn: async () => unwrap(await (await apiClient()).v1.admin['email-sign-in'].get()),
})

export async function setEmailSignInRequest(enabled: boolean) {
	return unwrap(await (await apiClient()).v1.admin['email-sign-in'].patch({ enabled }))
}

export async function grantOrgCreditsRequest(orgId: string, input: GrantCreditsBody) {
	return unwrap(await (await apiClient()).v1.admin.orgs({ orgId }).grant.post(input))
}

export async function setOrgCapsRequest(orgId: string, input: SetOrgCapsBody) {
	return unwrap(await (await apiClient()).v1.admin.orgs({ orgId }).caps.patch(input))
}

export async function setOrgSuspendedRequest(orgId: string, input: SetOrgSuspendedBody) {
	return unwrap(await (await apiClient()).v1.admin.orgs({ orgId }).status.patch(input))
}

export async function setOrgVoiceRequest(orgId: string, input: SetOrgVoiceBody) {
	return unwrap(await (await apiClient()).v1.admin.orgs({ orgId }).voice.patch(input))
}
