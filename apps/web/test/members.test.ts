import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import {
	acceptInviteOp,
	createInviteLinkOp,
	getInviteInfo,
	invoke,
	listMembersAndInvitesOp,
	OperationError,
	type Principal,
	revokeInviteOp,
} from '@hare/core'
import type { OrgRole } from '@hare/core/schemas'
import { createDb } from '@hare/data'
import {
	invitation as invitationTable,
	member as memberTable,
	user as userTable,
} from '@hare/data/auth-schema'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import { memberActions } from '../src/lib/member-queries'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

const asPrincipal = (user: {
	id: string
	name: string
	email: string
	image?: string | null
}): Principal => ({
	user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
	isPlatformAdmin: async () => false,
})

async function owner(email: string) {
	const user = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers: user.headers })
	return { ...user, organizationId, principal: asPrincipal(user.user) }
}

async function addOrgMember(organizationId: string, email: string, role: 'admin' | 'member') {
	const user = await signUp(email)
	await auth.api.addMember({ body: { organizationId, userId: user.user.id, role } })
	return { ...user, principal: asPrincipal(user.user) }
}

async function expectErrorStatus(promise: Promise<unknown>, status: OperationError['status']) {
	await expect(promise).rejects.toSatisfy(
		(err: unknown) => err instanceof OperationError && err.status === status,
	)
}

describe('members and invites operations', () => {
	it('creates an invite link, lists members and pending invites, and accepts it', async () => {
		const o = await owner('m-happy-owner@example.com')
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)
		expect(invite).toMatchObject({
			organizationId: o.organizationId,
			role: 'member',
			status: 'pending',
		})

		const before = await invoke(
			listMembersAndInvitesOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)
		expect(before.role).toBe('owner')
		expect(before.organizationId).toBe(o.organizationId)
		expect(before.members.some((m) => m.userId === o.user.id && m.role === 'owner')).toBe(true)
		expect(before.invitations.some((i) => i.id === invite.id)).toBe(true)

		const info = await getInviteInfo({ db, invitationId: invite.id })
		expect(info).toMatchObject({
			id: invite.id,
			organizationId: o.organizationId,
			role: 'member',
			status: 'pending',
			expired: false,
			valid: true,
		})

		const joiner = await signUp('m-happy-joiner@example.com')
		const joined = await invoke(acceptInviteOp, { db }, asPrincipal(joiner.user), {
			invitationId: invite.id,
		})
		expect(joined).toEqual({ organizationId: o.organizationId, role: 'member' })

		const [membership] = await db
			.select()
			.from(memberTable)
			.where(
				and(
					eq(memberTable.organizationId, o.organizationId),
					eq(memberTable.userId, joiner.user.id),
				),
			)
		expect(membership?.role).toBe('member')

		const after = await invoke(
			listMembersAndInvitesOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)
		expect(after.members.some((m) => m.userId === joiner.user.id && m.role === 'member')).toBe(true)
		expect(after.invitations.some((i) => i.id === invite.id)).toBe(false)
	})

	it('revokes a pending invite link and rejects revoking another org’s invite', async () => {
		const a = await owner('m-revoke-a@example.com')
		const b = await owner('m-revoke-b@example.com')
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			a.principal,
			undefined,
			a.organizationId,
		)

		await expectErrorStatus(
			invoke(revokeInviteOp, { db }, b.principal, { invitationId: invite.id }, b.organizationId),
			'NOT_FOUND',
		)

		const revoked = await invoke(
			revokeInviteOp,
			{ db },
			a.principal,
			{ invitationId: invite.id },
			a.organizationId,
		)
		expect(revoked).toEqual({ id: invite.id, status: 'canceled' })

		const info = await getInviteInfo({ db, invitationId: invite.id })
		expect(info).toMatchObject({ status: 'canceled', valid: false })
	})

	it('enforces permissions for listMembersAndInvites', async () => {
		const o = await owner('m-perm-list-owner@example.com')
		const member = await addOrgMember(o.organizationId, 'm-perm-list-member@example.com', 'member')
		const outsider = await signUp('m-perm-list-outsider@example.com')

		expect(
			(await invoke(listMembersAndInvitesOp, { db }, member.principal, undefined, o.organizationId))
				.role,
		).toBe('member')
		await expectErrorStatus(
			invoke(
				listMembersAndInvitesOp,
				{ db },
				asPrincipal(outsider.user),
				undefined,
				o.organizationId,
			),
			'FORBIDDEN',
		)
		await expectErrorStatus(
			invoke(listMembersAndInvitesOp, { db }, null, undefined, o.organizationId),
			'UNAUTHORIZED',
		)
	})

	it('enforces permissions for createInviteLink', async () => {
		const o = await owner('m-perm-create-owner@example.com')
		const admin = await addOrgMember(o.organizationId, 'm-perm-create-admin@example.com', 'admin')
		const member = await addOrgMember(
			o.organizationId,
			'm-perm-create-member@example.com',
			'member',
		)
		const outsider = await signUp('m-perm-create-outsider@example.com')

		expect(
			(await invoke(createInviteLinkOp, { db }, admin.principal, undefined, o.organizationId)).role,
		).toBe('member')
		await expectErrorStatus(
			invoke(createInviteLinkOp, { db }, member.principal, undefined, o.organizationId),
			'FORBIDDEN',
		)
		await expectErrorStatus(
			invoke(createInviteLinkOp, { db }, asPrincipal(outsider.user), undefined, o.organizationId),
			'FORBIDDEN',
		)
		await expectErrorStatus(
			invoke(createInviteLinkOp, { db }, null, undefined, o.organizationId),
			'UNAUTHORIZED',
		)
	})

	it('enforces permissions for revokeInvite', async () => {
		const o = await owner('m-perm-rev-owner@example.com')
		const member = await addOrgMember(o.organizationId, 'm-perm-rev-member@example.com', 'member')
		const outsider = await signUp('m-perm-rev-outsider@example.com')
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)

		await expectErrorStatus(
			invoke(
				revokeInviteOp,
				{ db },
				member.principal,
				{ invitationId: invite.id },
				o.organizationId,
			),
			'FORBIDDEN',
		)
		await expectErrorStatus(
			invoke(
				revokeInviteOp,
				{ db },
				asPrincipal(outsider.user),
				{ invitationId: invite.id },
				o.organizationId,
			),
			'FORBIDDEN',
		)
		await expectErrorStatus(
			invoke(revokeInviteOp, { db }, null, { invitationId: invite.id }, o.organizationId),
			'UNAUTHORIZED',
		)
	})

	it('enforces auth and validity rules for acceptInvite', async () => {
		const o = await owner('m-perm-acc-owner@example.com')
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)
		const joiner = await signUp('m-perm-acc-joiner@example.com')

		await expectErrorStatus(
			invoke(acceptInviteOp, { db }, null, { invitationId: invite.id }),
			'UNAUTHORIZED',
		)
		await expectErrorStatus(
			invoke(acceptInviteOp, { db }, asPrincipal(joiner.user), { invitationId: 'missing' }),
			'BAD_REQUEST',
		)

		await db
			.update(invitationTable)
			.set({ expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(invitationTable.id, invite.id))
		await expectErrorStatus(
			invoke(acceptInviteOp, { db }, asPrincipal(joiner.user), { invitationId: invite.id }),
			'BAD_REQUEST',
		)
	})

	it('lets an existing member open a link without using it up or changing their role', async () => {
		const o = await owner('m-self-owner@example.com')
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)
		const accept = (principal: Principal) =>
			invoke(acceptInviteOp, { db }, principal, { invitationId: invite.id })
		expect(await accept(o.principal)).toEqual({ organizationId: o.organizationId, role: 'owner' })
		const joiner = await signUp('m-self-joiner@example.com')
		expect((await accept(asPrincipal(joiner.user))).role).toBe('member')

		// Revoking the used link does not pretend to undo the join.
		const revoke = invoke(
			revokeInviteOp,
			{ db },
			o.principal,
			{ invitationId: invite.id },
			o.organizationId,
		)
		await expectErrorStatus(revoke, 'CONFLICT')
		expect(await getInviteInfo({ db, invitationId: invite.id })).toMatchObject({
			status: 'accepted',
		})
	})

	it('keeps an emailed invite for its verified recipient and hides it from plain members', async () => {
		const o = await owner('m-email-owner@example.com')
		const member = await addOrgMember(o.organizationId, 'm-email-member@example.com', 'member')
		const id = crypto.randomUUID()
		await db.insert(invitationTable).values({
			id,
			organizationId: o.organizationId,
			email: 'M-Email-Invitee@example.com',
			role: 'admin',
			status: 'pending',
			expiresAt: new Date(Date.now() + 60_000),
			inviterId: o.user.id,
		})
		const listed = async (principal: Principal) =>
			(
				await invoke(listMembersAndInvitesOp, { db }, principal, undefined, o.organizationId)
			).invitations.map((i) => i.id)
		expect(await listed(o.principal)).toContain(id)
		expect(await listed(member.principal)).not.toContain(id)

		const accept = (principal: Principal) =>
			invoke(acceptInviteOp, { db }, principal, { invitationId: id })
		const stranger = await signUp('m-email-stranger@example.com')
		await expectErrorStatus(accept(asPrincipal(stranger.user)), 'FORBIDDEN')

		const invitee = await signUp('m-email-invitee@example.com')
		const setVerified = (emailVerified: boolean) =>
			db.update(userTable).set({ emailVerified }).where(eq(userTable.id, invitee.user.id))
		await setVerified(false)
		await expectErrorStatus(accept(asPrincipal(invitee.user)), 'FORBIDDEN')
		await setVerified(true)
		expect((await accept(asPrincipal(invitee.user))).role).toBe('admin')
	})

	it('serves public invite info and invite cookie endpoints over /api/v1', async () => {
		const o = await owner('m-http-owner@example.com')
		const invite = await invoke(
			createInviteLinkOp,
			{ db },
			o.principal,
			undefined,
			o.organizationId,
		)

		expect((await exports.default.fetch(`${BASE}/api/v1/invites/does-not-exist`)).status).toBe(404)

		const infoRes = await exports.default.fetch(`${BASE}/api/v1/invites/${invite.id}`)
		expect(infoRes.status).toBe(200)
		expect(await infoRes.json()).toMatchObject({ id: invite.id, valid: true })

		const setCookieRes = await exports.default.fetch(`${BASE}/api/v1/invites/${invite.id}/cookie`, {
			method: 'POST',
		})
		expect(setCookieRes.status).toBe(200)
		expect(setCookieRes.headers.get('set-cookie')).toContain(`hare_invite=${invite.id}`)

		const badCookieRes = await exports.default.fetch(`${BASE}/api/v1/invites/missing/cookie`, {
			method: 'POST',
		})
		expect(badCookieRes.status).toBe(400)

		const clearCookieRes = await exports.default.fetch(`${BASE}/api/v1/invites/cookie`, {
			method: 'DELETE',
		})
		expect(clearCookieRes.status).toBe(200)
		expect(clearCookieRes.headers.get('set-cookie')).toContain('Max-Age=0')
	})
})

describe('what a viewer is offered', () => {
	const owner = { userId: 'o', role: 'owner' as const }
	const second = { userId: 'o2', role: 'owner' as const }
	const admin = { userId: 'a', role: 'admin' as const }
	const plain = { userId: 'm', role: 'member' as const }
	const actions = (viewer: { userId: string; role: OrgRole }, member: typeof viewer) =>
		memberActions({ viewer, member, members: [owner, admin, plain] })
	const nothing = { roles: [], canRemove: false, leave: 'no' }

	it('lets an owner give anyone else any other role', () => {
		expect(actions(owner, plain)).toEqual({
			roles: ['owner', 'admin'],
			canRemove: true,
			leave: 'no',
		})
		expect(actions(owner, second)).toEqual({
			roles: ['admin', 'member'],
			canRemove: true,
			leave: 'no',
		})
	})

	it('keeps owners, and the owner role, out of reach of a manager', () => {
		expect(actions(admin, owner)).toEqual(nothing)
		expect(actions(admin, plain)).toEqual({ roles: ['admin'], canRemove: true, leave: 'no' })
	})

	it('offers a member nothing but leaving', () => {
		expect(actions(plain, owner)).toEqual(nothing)
		expect(actions(plain, admin)).toEqual(nothing)
		expect(actions(plain, plain)).toEqual({ ...nothing, leave: 'yes' })
	})

	it('lets an owner leave only when another one stays', () => {
		expect(actions(owner, owner).leave).toBe('only-owner')
		const members = [owner, second]
		expect(memberActions({ viewer: owner, member: owner, members }).leave).toBe('yes')
	})
})
