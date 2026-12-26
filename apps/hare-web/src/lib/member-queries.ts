import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'
import { authClient } from './auth-client'

export type OrgRole = 'owner' | 'admin' | 'member'

interface OrgMember {
	userId: string
	role: OrgRole
}

/** What the viewer may do to a member, following the rules Better Auth enforces on the server. */
export function memberActions(options: {
	viewer: OrgMember
	member: OrgMember
	members: readonly OrgMember[]
}): { roles: OrgRole[]; canRemove: boolean; leave: 'no' | 'yes' | 'only-owner' } {
	const { viewer, member, members } = options
	if (member.userId === viewer.userId) {
		const onlyOwner =
			member.role === 'owner' && members.filter((m) => m.role === 'owner').length === 1
		return { roles: [], canRemove: false, leave: onlyOwner ? 'only-owner' : 'yes' }
	}
	const manages = viewer.role === 'owner' || (viewer.role === 'admin' && member.role !== 'owner')
	const offered: OrgRole[] =
		viewer.role === 'owner' ? ['owner', 'admin', 'member'] : ['admin', 'member']
	return {
		roles: manages ? offered.filter((role) => role !== member.role) : [],
		canRemove: manages,
		leave: 'no',
	}
}

function unwrapAuth(result: { error: { message?: string } | null }) {
	if (result.error) throw new Error(result.error.message || 'Something went wrong.')
}

export async function setMemberRoleRequest(options: {
	organizationId: string
	memberId: string
	role: OrgRole
}) {
	unwrapAuth(await authClient.organization.updateMemberRole(options))
}

export async function removeMemberRequest(options: { organizationId: string; memberId: string }) {
	unwrapAuth(
		await authClient.organization.removeMember({
			organizationId: options.organizationId,
			memberIdOrEmail: options.memberId,
		}),
	)
}

export async function leaveOrganizationRequest(organizationId: string) {
	unwrapAuth(await authClient.organization.leave({ organizationId }))
}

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
