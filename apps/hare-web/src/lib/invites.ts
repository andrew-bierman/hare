// Server functions and query options for org members and invite links.
import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { deleteCookie, getRequestProtocol, setCookie } from '@tanstack/react-start/server'
import { APIError } from 'better-auth/api'
import { z } from 'zod'
import { requestCtx } from './agents.server'
import { INVITE_COOKIE } from './auth'
import {
	acceptOrgInvite,
	createOrgInviteLink,
	getInviteInfo,
	listOrgMembersAndInvites,
	revokeOrgInvite,
} from './invites.server'

const InviteIdInput = z.object({ invitationId: z.string().min(1) })

export const listMembersAndInvites = createServerFn({ method: 'GET' }).handler(() =>
	listOrgMembersAndInvites(requestCtx()),
)

export const createInviteLink = createServerFn({ method: 'POST' }).handler(() =>
	createOrgInviteLink(requestCtx()),
)

export const revokeInvite = createServerFn({ method: 'POST' })
	.validator(InviteIdInput)
	.handler(({ data }) => revokeOrgInvite({ ...requestCtx(), invitationId: data.invitationId }))

export const fetchInviteInfo = createServerFn({ method: 'GET' })
	.validator(InviteIdInput)
	.handler(({ data }) => getInviteInfo({ db: requestCtx().db, invitationId: data.invitationId }))

export const acceptInvite = createServerFn({ method: 'POST' })
	.validator(InviteIdInput)
	.handler(({ data }) => acceptOrgInvite({ ...requestCtx(), invitationId: data.invitationId }))

export const setInviteCookie = createServerFn({ method: 'POST' })
	.validator(InviteIdInput)
	.handler(async ({ data }) => {
		const info = await getInviteInfo({ db: requestCtx().db, invitationId: data.invitationId })
		if (!info?.valid) {
			throw new APIError('BAD_REQUEST', { message: 'This invite link is not valid.' })
		}
		setCookie(INVITE_COOKIE, data.invitationId, {
			httpOnly: true,
			secure: getRequestProtocol() === 'https',
			sameSite: 'lax',
			path: '/',
			maxAge: 900,
		})
	})

export const clearInviteCookie = createServerFn({ method: 'POST' }).handler(() => {
	deleteCookie(INVITE_COOKIE, {
		httpOnly: true,
		secure: getRequestProtocol() === 'https',
		sameSite: 'lax',
		path: '/',
	})
})

export const membersQuery = queryOptions({
	queryKey: ['members'],
	queryFn: () => listMembersAndInvites(),
})
