// Org members and invite-by-link logic, server side. Uses Better Auth's organization plugin API
// for listing members/invitations, creating invitations (no email sending), revoking, and adding
// members. Because invite links are not tied to an email address, createOrgInviteLink stores a
// synthetic placeholder email and acceptOrgInvite validates the invitation row and calls addMember.
import type { Db } from '@hare/data'
import { invitation, member as memberTable, organization } from '@hare/data/auth-schema'
import { APIError } from 'better-auth/api'
import { and, eq, gt } from 'drizzle-orm'
import type { Ctx } from './agents.server'
import { type OrgRole, requireMember, requireSession } from './auth-guards'

/** Lists the active org's members and pending, unexpired invitations. */
export async function listOrgMembersAndInvites(ctx: Ctx) {
	const { organizationId, member } = await requireMember(ctx)
	const [{ members }, invitations] = await Promise.all([
		ctx.auth.api.listMembers({ headers: ctx.headers, query: { organizationId } }),
		ctx.auth.api.listInvitations({ headers: ctx.headers, query: { organizationId } }),
	])
	const now = Date.now()
	return {
		role: member.role as OrgRole,
		organizationId,
		members: members.map((m) => ({
			id: m.id,
			userId: m.userId,
			role: m.role as OrgRole,
			name: m.user.name,
			email: m.user.email,
			image: m.user.image ?? null,
		})),
		invitations: invitations
			.filter((inv) => inv.status === 'pending' && new Date(inv.expiresAt).getTime() > now)
			.map((inv) => ({
				id: inv.id,
				role: (inv.role || 'member') as OrgRole,
				expiresAt: new Date(inv.expiresAt).toISOString(),
			})),
	}
}

/** Creates a member-role invite link via Better Auth's organization plugin (owners and admins only). */
export async function createOrgInviteLink(ctx: Ctx) {
	const { organizationId } = await requireMember({ ...ctx, roles: ['owner', 'admin'] })
	const created = await ctx.auth.api.createInvitation({
		headers: ctx.headers,
		body: {
			email: `invite-${crypto.randomUUID()}@invite.hare.invalid`,
			role: 'member',
			organizationId,
		},
	})
	return {
		id: created.id,
		organizationId: created.organizationId,
		role: (created.role || 'member') as OrgRole,
		status: created.status,
		expiresAt: new Date(created.expiresAt).toISOString(),
	}
}

/** Revokes a pending invitation via Better Auth's organization plugin (owners and admins only). */
export async function revokeOrgInvite(ctx: Ctx & { invitationId: string }) {
	await requireMember({ ...ctx, roles: ['owner', 'admin'] })
	const canceled = await ctx.auth.api.cancelInvitation({
		headers: ctx.headers,
		body: { invitationId: ctx.invitationId },
	})
	return { id: canceled?.id ?? ctx.invitationId, status: canceled?.status ?? 'canceled' }
}

/** Public lookup for the accept route so signed-out visitors see the org name and invite status. */
export async function getInviteInfo(options: { db: Db; invitationId: string }) {
	const [row] = await options.db
		.select({
			id: invitation.id,
			organizationId: invitation.organizationId,
			organizationName: organization.name,
			role: invitation.role,
			status: invitation.status,
			expiresAt: invitation.expiresAt,
		})
		.from(invitation)
		.innerJoin(organization, eq(organization.id, invitation.organizationId))
		.where(eq(invitation.id, options.invitationId))
		.limit(1)
	if (!row) return null
	const expired = row.expiresAt.getTime() <= Date.now()
	return {
		id: row.id,
		organizationId: row.organizationId,
		organizationName: row.organizationName,
		role: (row.role || 'member') as OrgRole,
		status: row.status,
		expiresAt: row.expiresAt.toISOString(),
		expired,
		valid: row.status === 'pending' && !expired,
	}
}

/** Accepts a valid, unexpired pending invite link, joins the caller as member, and activates the org. */
export async function acceptOrgInvite(ctx: Ctx & { invitationId: string }) {
	const session = await requireSession(ctx)
	const [existing] = await ctx.db
		.select()
		.from(invitation)
		.where(eq(invitation.id, ctx.invitationId))
		.limit(1)
	if (!existing) throw new APIError('BAD_REQUEST', { message: 'Invitation not found.' })
	if (existing.status === 'canceled')
		throw new APIError('BAD_REQUEST', { message: 'This invitation has been revoked.' })
	if (existing.status !== 'pending')
		throw new APIError('BAD_REQUEST', { message: 'This invitation has already been used.' })
	if (existing.expiresAt.getTime() <= Date.now())
		throw new APIError('BAD_REQUEST', { message: 'This invitation has expired.' })

	const [claimed] = await ctx.db
		.update(invitation)
		.set({ status: 'accepted' })
		.where(
			and(
				eq(invitation.id, ctx.invitationId),
				eq(invitation.status, 'pending'),
				gt(invitation.expiresAt, new Date()),
			),
		)
		.returning()
	if (!claimed)
		throw new APIError('BAD_REQUEST', { message: 'This invitation is no longer valid.' })

	const role = (claimed.role || 'member') as OrgRole
	const [alreadyMember] = await ctx.db
		.select({ id: memberTable.id })
		.from(memberTable)
		.where(
			and(
				eq(memberTable.organizationId, claimed.organizationId),
				eq(memberTable.userId, session.user.id),
			),
		)
		.limit(1)

	if (!alreadyMember) {
		try {
			await ctx.auth.api.addMember({
				body: {
					organizationId: claimed.organizationId,
					userId: session.user.id,
					role,
				},
			})
		} catch (error) {
			await ctx.db
				.update(invitation)
				.set({ status: 'pending' })
				.where(eq(invitation.id, ctx.invitationId))
			throw error
		}
	}

	await ctx.auth.api.setActiveOrganization({
		headers: ctx.headers,
		body: { organizationId: claimed.organizationId },
	})
	return { organizationId: claimed.organizationId, role }
}
