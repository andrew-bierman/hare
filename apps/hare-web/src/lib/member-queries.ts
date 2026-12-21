import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const membersQuery = (orgId: string) =>
	queryOptions({
		queryKey: ['members', orgId] as const,
		queryFn: async () => unwrap(await (await apiClient()).v1.orgs({ orgId }).members.get()),
		enabled: Boolean(orgId),
	})

export async function createInviteLinkRequest(orgId: string) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).invites.post())
}

export async function revokeInviteRequest(orgId: string, invitationId: string) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).invites({ invitationId }).delete())
}

export async function fetchInviteInfoRequest(invitationId: string) {
	const result = await (await apiClient()).v1.invites({ invitationId }).get()
	if (result.status === 404) return null
	return unwrap(result)
}

export async function acceptInviteRequest(invitationId: string) {
	return unwrap(await (await apiClient()).v1.invites({ invitationId }).accept.post())
}

export async function setInviteCookieRequest(invitationId: string) {
	return unwrap(await (await apiClient()).v1.invites({ invitationId }).cookie.post())
}

export async function clearInviteCookieRequest() {
	return unwrap(await (await apiClient()).v1.invites.cookie.delete())
}
