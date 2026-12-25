// Org members and invite-by-link operations over @hare/data (no Better Auth dependency).
// Invite links are not tied to an email address, so createInviteLink stores a synthetic placeholder
// email and acceptInvite atomically claims the invitation row before inserting the member row.
import type { Db } from '@hare/data'
import { invitation, member, organization, user } from '@hare/data/auth-schema'
import { and, asc, eq, gt, like } from 'drizzle-orm'
import { z } from 'zod'
import { assertOrganizationScope, defineOperation, OperationError } from './operation'
import { AGENT_ADMIN_ROLES, InviteIdInput, type OrgRole } from './schemas'

/** Domain of the placeholder address on invite links; any other address names who the invite is for. */
const LINK_INVITE_DOMAIN = '@invite.hare.invalid'
const INVITE_TTL_MS = 48 * 60 * 60 * 1000
const EmptyInput = z.void().or(z.undefined())
const OrgRoleSchema = z.enum(['owner', 'admin', 'member'])

export const MembersAndInvitesOutput = z.object({
	role: OrgRoleSchema,
	organizationId: z.string(),
	members: z.array(
		z.object({
			id: z.string(),
			userId: z.string(),
			role: OrgRoleSchema,
			name: z.string(),
			email: z.string(),
			image: z.string().nullable(),
		}),
	),
	invitations: z.array(
		z.object({
			id: z.string(),
			role: OrgRoleSchema,
			expiresAt: z.string(),
		}),
	),
})

export const CreatedInviteOutput = z.object({
	id: z.string(),
	organizationId: z.string(),
	role: OrgRoleSchema,
	status: z.string(),
	expiresAt: z.string(),
})

export const RevokedInviteOutput = z.object({
	id: z.string(),
	status: z.string(),
})

export const InviteInfoOutput = z.object({
	id: z.string(),
	organizationId: z.string(),
	organizationName: z.string(),
	role: OrgRoleSchema,
	status: z.string(),
	expiresAt: z.string(),
	expired: z.boolean(),
	valid: z.boolean(),
})

export const AcceptedInviteOutput = z.object({
	organizationId: z.string(),
	role: OrgRoleSchema,
})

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

export const listMembersAndInvitesOp = defineOperation({
	name: 'listMembersAndInvites',
	summary: 'List members and pending invitations in an organization',
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/members' },
	input: EmptyInput,
	output: MembersAndInvitesOutput,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const now = new Date()
		const [memberRows, invitationRows] = await Promise.all([
			ctx.db
				.select({
					id: member.id,
					userId: member.userId,
					role: member.role,
					name: user.name,
					email: user.email,
					image: user.image,
				})
				.from(member)
				.innerJoin(user, eq(user.id, member.userId))
				.where(eq(member.organizationId, org.id))
				.orderBy(asc(member.createdAt)),
			ctx.db
				.select({
					id: invitation.id,
					role: invitation.role,
					expiresAt: invitation.expiresAt,
				})
				.from(invitation)
				.where(
					and(
						eq(invitation.organizationId, org.id),
						eq(invitation.status, 'pending'),
						gt(invitation.expiresAt, now),
						// An emailed invite can carry a privileged role; only those who manage invites see it.
						AGENT_ADMIN_ROLES.includes(org.role)
							? undefined
							: like(invitation.email, `%${LINK_INVITE_DOMAIN}`),
					),
				),
		])
		return {
			role: org.role,
			organizationId: org.id,
			members: memberRows.map((m) => ({
				id: m.id,
				userId: m.userId,
				role: m.role as OrgRole,
				name: m.name,
				email: m.email,
				image: m.image ?? null,
			})),
			invitations: invitationRows.map((inv) => ({
				id: inv.id,
				role: (inv.role || 'member') as OrgRole,
				expiresAt: inv.expiresAt.toISOString(),
			})),
		}
	},
})

export const createInviteLinkOp = defineOperation({
	name: 'createInviteLink',
	summary: 'Create a member invite link for an organization',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/invites' },
	input: EmptyInput,
	output: CreatedInviteOutput,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const id = crypto.randomUUID()
		const expiresAt = new Date(Date.now() + INVITE_TTL_MS)
		await ctx.db.insert(invitation).values({
			id,
			organizationId: org.id,
			email: `invite-${crypto.randomUUID()}${LINK_INVITE_DOMAIN}`,
			role: 'member',
			status: 'pending',
			expiresAt,
			inviterId: ctx.principal.user.id,
		})
		return {
			id,
			organizationId: org.id,
			role: 'member' as OrgRole,
			status: 'pending',
			expiresAt: expiresAt.toISOString(),
		}
	},
})

export const revokeInviteOp = defineOperation({
	name: 'revokeInvite',
	summary: 'Revoke a pending organization invite link',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/invites/:invitationId' },
	input: InviteIdInput,
	output: RevokedInviteOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [updated] = await ctx.db
			.update(invitation)
			.set({ status: 'canceled' })
			.where(
				and(
					eq(invitation.id, input.invitationId),
					eq(invitation.organizationId, org.id),
					eq(invitation.status, 'pending'),
				),
			)
			.returning({ id: invitation.id, status: invitation.status })
		if (!updated) {
			const [existing] = await ctx.db
				.select({ status: invitation.status })
				.from(invitation)
				.where(and(eq(invitation.id, input.invitationId), eq(invitation.organizationId, org.id)))
				.limit(1)
			if (!existing) throw new OperationError('NOT_FOUND', 'Invitation not found.')
			// Revoking twice is harmless; an accepted invite already made a member, so say so.
			if (existing.status === 'canceled') return { id: input.invitationId, status: 'canceled' }
			throw new OperationError('CONFLICT', 'This invitation has already been used.')
		}
		return { id: updated.id, status: updated.status }
	},
})

export const acceptInviteOp = defineOperation({
	name: 'acceptInvite',
	summary: 'Accept a pending invite link and join its organization',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/invites/:invitationId/accept' },
	input: InviteIdInput,
	output: AcceptedInviteOutput,
	run: async (ctx, input) => {
		const [existing] = await ctx.db
			.select()
			.from(invitation)
			.where(eq(invitation.id, input.invitationId))
			.limit(1)
		if (!existing) throw new OperationError('BAD_REQUEST', 'Invitation not found.')
		assertOrganizationScope(ctx.principal, existing.organizationId)
		if (existing.status === 'canceled')
			throw new OperationError('BAD_REQUEST', 'This invitation has been revoked.')
		if (existing.status !== 'pending')
			throw new OperationError('BAD_REQUEST', 'This invitation has already been used.')
		if (existing.expiresAt.getTime() <= Date.now())
			throw new OperationError('BAD_REQUEST', 'This invitation has expired.')
		if (!existing.email.endsWith(LINK_INVITE_DOMAIN)) {
			const [account] = await ctx.db
				.select({ email: user.email, emailVerified: user.emailVerified })
				.from(user)
				.where(eq(user.id, ctx.principal.user.id))
				.limit(1)
			if (!account?.emailVerified || account.email.toLowerCase() !== existing.email.toLowerCase())
				throw new OperationError('FORBIDDEN', 'This invitation is for another email address.')
		}
		// Someone who already belongs keeps their role and leaves the single-use link for its recipient.
		const [current] = await ctx.db
			.select({ role: member.role })
			.from(member)
			.where(
				and(
					eq(member.organizationId, existing.organizationId),
					eq(member.userId, ctx.principal.user.id),
				),
			)
			.limit(1)
		if (current) return { organizationId: existing.organizationId, role: current.role as OrgRole }

		const [claimed] = await ctx.db
			.update(invitation)
			.set({ status: 'accepted' })
			.where(
				and(
					eq(invitation.id, input.invitationId),
					eq(invitation.status, 'pending'),
					gt(invitation.expiresAt, new Date()),
				),
			)
			.returning()
		if (!claimed) throw new OperationError('BAD_REQUEST', 'This invitation is no longer valid.')

		const role = (claimed.role || 'member') as OrgRole
		try {
			await ctx.db.insert(member).values({
				id: crypto.randomUUID(),
				organizationId: claimed.organizationId,
				userId: ctx.principal.user.id,
				role,
				createdAt: new Date(),
			})
		} catch (error) {
			await ctx.db
				.update(invitation)
				.set({ status: 'pending' })
				.where(and(eq(invitation.id, input.invitationId), eq(invitation.status, 'accepted')))
			throw error
		}

		return { organizationId: claimed.organizationId, role }
	},
})
