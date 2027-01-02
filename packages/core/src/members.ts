// Org members and invite-by-link operations over @hare/data (no Better Auth dependency).
// Invite links are not tied to an email address, so createInviteLink stores a synthetic placeholder
// email and acceptInvite claims the invitation and inserts the member row in one transaction.
import { type Db, isEmailClosing, listMemberThreads } from '@hare/data'
import { invitation, member, organization, user } from '@hare/data/auth-schema'
import { and, asc, desc, eq, exists, gt, inArray, like, ne, notExists, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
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
			/** Who an emailed invite is for; null for an invite link anyone can use. */
			email: z.string().nullable(),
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

export const InviteByEmailBody = z.object({ email: z.email().max(254) })
export const EmailInviteOutput = CreatedInviteOutput.extend({ email: z.string() })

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

export const MemberIdInput = z.object({ memberId: z.string().min(1) })
export const ChangeMemberRoleBody = z.object({ role: OrgRoleSchema })
export const ChangeMemberRoleInput = ChangeMemberRoleBody.extend({
	memberId: z.string().min(1),
})
export const UpdatedMemberRoleOutput = z.object({
	id: z.string(),
	role: OrgRoleSchema,
})
export const RemovedMemberOutput = z.object({ id: z.string() })
export const LeftOrganizationOutput = z.object({ organizationId: z.string() })

function hasBatch(db: Db): boolean {
	return typeof (db as Partial<Pick<Db, 'batch'>>).batch === 'function'
}

/** Gives an org left without an owner its oldest remaining admin, else its oldest member, as owner. */
export function promoteSuccessor(db: Db, organizationId: string) {
	const candidate = alias(member, 'candidate')
	const hasOwner = db
		.select({ id: candidate.id })
		.from(candidate)
		.where(and(eq(candidate.organizationId, organizationId), eq(candidate.role, 'owner')))
	const successor = db
		.select({ id: candidate.id })
		.from(candidate)
		.where(eq(candidate.organizationId, organizationId))
		.orderBy(desc(eq(candidate.role, 'admin')), asc(candidate.createdAt))
		.limit(1)
	return db
		.update(member)
		.set({ role: 'owner' })
		.where(and(inArray(member.id, successor), notExists(hasOwner)))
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
		const membersQuery = ctx.db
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
			.orderBy(asc(member.createdAt))
		const invitationsQuery = ctx.db
			.select({
				id: invitation.id,
				role: invitation.role,
				expiresAt: invitation.expiresAt,
				email: invitation.email,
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
			)
		const [memberRows, invitationRows] = hasBatch(ctx.db)
			? await ctx.db.batch([membersQuery, invitationsQuery])
			: await Promise.all([membersQuery, invitationsQuery])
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
				email: inv.email.endsWith(LINK_INVITE_DOMAIN) ? null : inv.email,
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

export const inviteByEmailOp = defineOperation({
	name: 'inviteByEmail',
	summary: 'Email someone an invitation to join an organization',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/invites/email' },
	input: InviteByEmailBody,
	output: EmailInviteOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		if (!ctx.sendLinkMail || !ctx.webhookBaseUrl)
			throw new OperationError(
				'BAD_REQUEST',
				'This server cannot send email. Create an invite link instead.',
			)
		const email = input.email.trim().toLowerCase()
		if (await isEmailClosing(ctx.db, email))
			throw new OperationError('CONFLICT', 'This email cannot be invited right now.')
		const now = new Date()
		const [[details], [alreadyMember], [pending]] = await Promise.all([
			ctx.db
				.select({ name: organization.name })
				.from(organization)
				.where(eq(organization.id, org.id))
				.limit(1),
			ctx.db
				.select({ id: member.id })
				.from(member)
				.innerJoin(user, eq(user.id, member.userId))
				.where(and(eq(member.organizationId, org.id), eq(sql`lower(${user.email})`, email)))
				.limit(1),
			ctx.db
				.select({ id: invitation.id, role: invitation.role, expiresAt: invitation.expiresAt })
				.from(invitation)
				.where(
					and(
						eq(invitation.organizationId, org.id),
						eq(invitation.email, email),
						eq(invitation.status, 'pending'),
						gt(invitation.expiresAt, now),
					),
				)
				.limit(1),
		])
		if (alreadyMember) throw new OperationError('CONFLICT', `${email} is already a member.`)
		// Inviting the same address again sends the invite it already has.
		const invite = pending ?? {
			id: crypto.randomUUID(),
			role: 'member',
			expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
		}
		if (!pending)
			await ctx.db.insert(invitation).values({
				...invite,
				organizationId: org.id,
				email,
				status: 'pending',
				inviterId: ctx.principal.user.id,
			})
		const organizationName = details?.name ?? 'an organization'
		const inviter = ctx.principal.user.name || ctx.principal.user.email
		await ctx.sendLinkMail({
			to: email,
			subject: `Join ${organizationName} on Hare`,
			intro: `${inviter} invited you to join ${organizationName} on Hare.`,
			linkLabel: 'Accept the invitation',
			url: `${ctx.webhookBaseUrl.replace(/\/+$/, '')}/invite/${invite.id}`,
			outro: `Open the link and sign in with ${email}. The invitation stops working on ${invite.expiresAt.toUTCString()}.`,
		})
		return {
			id: invite.id,
			organizationId: org.id,
			role: (invite.role || 'member') as OrgRole,
			status: 'pending',
			expiresAt: invite.expiresAt.toISOString(),
			email,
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
		// Someone who already belongs keeps their role and leaves the single-use link for its recipient.
		const isCaller = and(
			eq(member.organizationId, existing.organizationId),
			eq(member.userId, ctx.principal.user.id),
		)
		const currentMembership = () =>
			ctx.db
				.select({ organizationId: member.organizationId, role: member.role })
				.from(member)
				.where(isCaller)
				.limit(1)
		let current: { organizationId: string; role: string } | undefined
		if (!existing.email.endsWith(LINK_INVITE_DOMAIN)) {
			// Batch the account email check with the existing-membership check, keeping FORBIDDEN precedence.
			const accountQuery = ctx.db
				.select({ email: user.email, emailVerified: user.emailVerified })
				.from(user)
				.where(eq(user.id, ctx.principal.user.id))
				.limit(1)
			const membershipQuery = currentMembership()
			const [[account], [found]] = hasBatch(ctx.db)
				? await ctx.db.batch([accountQuery, membershipQuery])
				: await Promise.all([accountQuery, membershipQuery])
			if (!account?.emailVerified || account.email.toLowerCase() !== existing.email.toLowerCase())
				throw new OperationError('FORBIDDEN', 'This invitation is for another email address.')
			current = found
		} else {
			;[current] = await currentMembership()
		}
		if (current) return { organizationId: existing.organizationId, role: current.role as OrgRole }

		// One transaction, and each statement tests the rows as they are inside it: `member` has no unique
		// index, so two links accepted at once would otherwise add the same person twice.
		const memberId = crypto.randomUUID()
		const now = new Date()
		const [joined] = await ctx.db.batch([
			ctx.db
				.insert(member)
				.select(
					ctx.db
						.select({
							id: sql<string>`${memberId}`.as('id'),
							organizationId: invitation.organizationId,
							userId: sql<string>`${ctx.principal.user.id}`.as('user_id'),
							role: sql<string>`coalesce(${invitation.role}, 'member')`.as('role'),
							createdAt: sql<Date>`${now.getTime()}`.as('created_at'),
						})
						.from(invitation)
						.where(
							and(
								eq(invitation.id, input.invitationId),
								eq(invitation.status, 'pending'),
								gt(invitation.expiresAt, now),
								notExists(ctx.db.select({ id: member.id }).from(member).where(isCaller)),
							),
						),
				)
				.returning({ organizationId: member.organizationId, role: member.role }),
			ctx.db
				.update(invitation)
				.set({ status: 'accepted' })
				.where(
					and(
						eq(invitation.id, input.invitationId),
						exists(ctx.db.select({ id: member.id }).from(member).where(eq(member.id, memberId))),
					),
				),
		])
		const [membership] = joined.length > 0 ? joined : await currentMembership()
		if (!membership) throw new OperationError('BAD_REQUEST', 'This invitation is no longer valid.')

		return { organizationId: membership.organizationId, role: membership.role as OrgRole }
	},
})

export const changeMemberRoleOp = defineOperation({
	name: 'changeMemberRole',
	summary: "Change an organization member's role",
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'PATCH', path: '/orgs/:orgId/members/:memberId' },
	input: ChangeMemberRoleInput,
	output: UpdatedMemberRoleOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [target] = await ctx.db
			.select({ id: member.id, userId: member.userId, role: member.role })
			.from(member)
			.where(and(eq(member.organizationId, org.id), eq(member.id, input.memberId)))
			.limit(1)
		if (!target) throw new OperationError('NOT_FOUND', 'Member not found.')
		// Matches Web memberActions: nobody changes their own role, and managers cannot touch owners.
		if (target.userId === ctx.principal.user.id)
			throw new OperationError('FORBIDDEN', 'You cannot change your own role.')
		if (org.role !== 'owner') {
			if (target.role === 'owner')
				throw new OperationError('FORBIDDEN', "Only another owner can change an owner's role.")
			if (input.role === 'owner')
				throw new OperationError('FORBIDDEN', 'Only an owner can make someone an owner.')
		}
		if (target.role === input.role) return { id: target.id, role: target.role }
		const updateRole = ctx.db
			.update(member)
			.set({ role: input.role })
			.where(and(eq(member.id, target.id), eq(member.organizationId, org.id)))
			.returning({ id: member.id, role: member.role })
		// A concurrent demotion can leave no owner; batch successor promotion atomically in one D1 round-trip.
		const [updated] =
			target.role === 'owner' && input.role !== 'owner'
				? (await ctx.db.batch([updateRole, promoteSuccessor(ctx.db, org.id)]))[0]
				: await updateRole
		if (!updated) throw new OperationError('NOT_FOUND', 'Member not found.')
		return { id: updated.id, role: updated.role as OrgRole }
	},
})

export const removeMemberOp = defineOperation({
	name: 'removeMember',
	summary: 'Remove a member from an organization',
	permission: { kind: 'org', roles: AGENT_ADMIN_ROLES },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/members/:memberId' },
	input: MemberIdInput,
	output: RemovedMemberOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [target] = await ctx.db
			.select({ id: member.id, userId: member.userId, role: member.role })
			.from(member)
			.where(and(eq(member.organizationId, org.id), eq(member.id, input.memberId)))
			.limit(1)
		if (!target) throw new OperationError('NOT_FOUND', 'Member not found.')
		if (target.userId === ctx.principal.user.id)
			throw new OperationError('FORBIDDEN', 'Use Leave organization to remove yourself.')
		// Better Auth answers a manager who removes an owner as if the manager were leaving; keep that
		// mapping in the API contract so Apple/Web show the same human message.
		if (org.role !== 'owner' && target.role === 'owner')
			throw new OperationError('FORBIDDEN', 'Only another owner can remove an owner.')
		const [, removedRows] = await ctx.db.batch([
			listMemberThreads(ctx.db, { organizationId: org.id, userId: target.userId }),
			ctx.db
				.delete(member)
				.where(and(eq(member.id, target.id), eq(member.organizationId, org.id)))
				.returning({ id: member.id }),
			promoteSuccessor(ctx.db, org.id),
		])
		const [removed] = removedRows
		if (!removed) throw new OperationError('NOT_FOUND', 'Member not found.')
		return { id: removed.id }
	},
})

export const leaveOrganizationOp = defineOperation({
	name: 'leaveOrganization',
	summary: 'Leave an organization',
	permission: { kind: 'org' },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/leave' },
	input: EmptyInput,
	output: LeftOrganizationOutput,
	run: async (ctx) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const [caller] = await ctx.db
			.select({ id: member.id, role: member.role })
			.from(member)
			.where(and(eq(member.organizationId, org.id), eq(member.userId, ctx.principal.user.id)))
			.limit(1)
		if (!caller) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		const otherOwner = alias(member, 'other_owner')
		const anotherOwner = ctx.db
			.select({ id: otherOwner.id })
			.from(otherOwner)
			.where(
				and(
					eq(otherOwner.organizationId, org.id),
					eq(otherOwner.role, 'owner'),
					ne(otherOwner.id, caller.id),
				),
			)
		// The exists check runs with the delete, and successor promotion runs atomically in the same batch.
		const [, removedRows] = await ctx.db.batch([
			listMemberThreads(ctx.db, { organizationId: org.id, userId: ctx.principal.user.id }),
			ctx.db
				.delete(member)
				.where(
					and(eq(member.id, caller.id), caller.role === 'owner' ? exists(anotherOwner) : undefined),
				)
				.returning({ id: member.id }),
			promoteSuccessor(ctx.db, org.id),
		])
		const [removed] = removedRows
		if (!removed)
			throw new OperationError('FORBIDDEN', 'You cannot leave the organization as the only owner.')
		return { organizationId: org.id }
	},
})
