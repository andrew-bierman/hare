import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'
import { createRecordingApiClient, type RecordingApiClient } from './recording-api'

const apiState = vi.hoisted(() => ({
	client: null as RecordingApiClient | null,
}))
const authState = vi.hoisted(() => ({
	organization: {
		updateMemberRole: vi.fn(),
		removeMember: vi.fn(),
		leave: vi.fn(),
	},
}))

vi.mock('../src/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return { ...actual, apiClient: () => Promise.resolve({ v1: apiState.client!.v1 }) }
})

vi.mock('../src/lib/auth-client', () => ({
	authClient: new Proxy(
		{},
		{
			get: (_target, prop) => (prop === 'organization' ? authState.organization : undefined),
		},
	),
}))

import {
	acceptInviteRequest,
	clearInviteCookieRequest,
	createInviteLinkRequest,
	fetchInviteInfoRequest,
	leaveOrganizationRequest,
	membersQuery,
	removeMemberRequest,
	revokeInviteRequest,
	setInviteCookieRequest,
	setMemberRoleRequest,
} from '../src/lib/member-queries'

let client: RecordingApiClient

beforeEach(() => {
	client = createRecordingApiClient()
	apiState.client = client
	for (const mock of Object.values(authState.organization)) mock.mockReset()
})

type QueryFn = (context: unknown) => Promise<unknown>
async function runQuery(options: { queryFn?: unknown }) {
	const fn = options.queryFn
	if (typeof fn !== 'function') throw new Error('Missing queryFn')
	return (fn as QueryFn)({})
}

describe('member and invite API queries', () => {
	it('loads members only when an org id is present', async () => {
		const query = membersQuery('org-1')
		expect(query.queryKey).toEqual(['members', 'org-1'])
		expect(query.enabled).toBe(true)
		expect(membersQuery('').enabled).toBe(false)

		const members = { members: [{ id: 'member-1', role: 'owner' }] }
		client.respond(() => ({ data: members, error: null, status: 200 }))
		expect(await runQuery(query)).toEqual(members)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'members'],
			method: 'get',
			arg: undefined,
		})
	})

	it('creates, revokes, fetches, accepts, and cookies an invite', async () => {
		const orgInvites = ['v1', 'orgs', { orgId: 'org-1' }, 'invites']
		await createInviteLinkRequest('org-1')
		expect(client.calls.at(-1)).toEqual({
			path: orgInvites,
			method: 'post',
			arg: undefined,
		})

		await revokeInviteRequest('org-1', 'invite-1')
		expect(client.calls.at(-1)).toEqual({
			path: [...orgInvites, { invitationId: 'invite-1' }],
			method: 'delete',
			arg: undefined,
		})

		client.respond(() => ({ data: null, error: { status: 404 }, status: 404 }))
		expect(await fetchInviteInfoRequest('invite-missing')).toBeNull()
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'invites', { invitationId: 'invite-missing' }],
			method: 'get',
			arg: undefined,
		})

		const invite = { organizationName: 'Acme', role: 'member' }
		client.respond(() => ({ data: invite, error: null, status: 200 }))
		expect(await fetchInviteInfoRequest('invite-1')).toEqual(invite)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'invites', { invitationId: 'invite-1' }],
			method: 'get',
			arg: undefined,
		})

		client.respond(() => ({ data: { accepted: true }, error: null, status: 200 }))
		await acceptInviteRequest('invite-1')
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'invites', { invitationId: 'invite-1' }, 'accept'],
			method: 'post',
			arg: undefined,
		})

		await setInviteCookieRequest('invite-1')
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'invites', { invitationId: 'invite-1' }, 'cookie'],
			method: 'post',
			arg: undefined,
		})

		await clearInviteCookieRequest()
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'invites', 'cookie'],
			method: 'delete',
			arg: undefined,
		})
	})
})

describe('Better Auth organization requests', () => {
	it('updates a member role and surfaces auth errors', async () => {
		const options = { organizationId: 'org-1', memberId: 'member-1', role: 'admin' as const }
		authState.organization.updateMemberRole.mockResolvedValueOnce({ error: null })
		await setMemberRoleRequest(options)
		expect(authState.organization.updateMemberRole).toHaveBeenCalledWith(options)

		authState.organization.updateMemberRole.mockResolvedValueOnce({
			error: { message: 'Only owners can change roles.' },
		})
		await expect(setMemberRoleRequest(options)).rejects.toThrow('Only owners can change roles.')

		authState.organization.updateMemberRole.mockResolvedValueOnce({ error: {} })
		await expect(setMemberRoleRequest(options)).rejects.toThrow('Something went wrong.')
	})

	it('remaps Better Auth’s only-owner leave error when removing an owner', async () => {
		const options = { organizationId: 'org-1', memberId: 'member-1' }
		authState.organization.removeMember.mockResolvedValueOnce({ error: null })
		await removeMemberRequest(options)
		expect(authState.organization.removeMember).toHaveBeenCalledWith({
			organizationId: 'org-1',
			memberIdOrEmail: 'member-1',
		})

		authState.organization.removeMember.mockResolvedValueOnce({
			error: {
				code: 'YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER',
				message: 'You cannot leave the organization as the only owner.',
			},
		})
		await expect(removeMemberRequest(options)).rejects.toThrow(
			'Only another owner can remove an owner.',
		)

		authState.organization.removeMember.mockResolvedValueOnce({
			error: { message: 'Not allowed.' },
		})
		await expect(removeMemberRequest(options)).rejects.toThrow('Not allowed.')
	})

	it('leaves an organization and surfaces auth errors', async () => {
		authState.organization.leave.mockResolvedValueOnce({ error: null })
		await leaveOrganizationRequest('org-1')
		expect(authState.organization.leave).toHaveBeenCalledWith({ organizationId: 'org-1' })

		authState.organization.leave.mockResolvedValueOnce({ error: { message: 'Last owner.' } })
		await expect(leaveOrganizationRequest('org-1')).rejects.toThrow('Last owner.')
	})
})
