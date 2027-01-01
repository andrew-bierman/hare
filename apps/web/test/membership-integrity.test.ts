// Memberships over HTTP: joining twice at once, leaving with sessions still open, and role lists.
import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { invitation, member } from '@hare/data/auth-schema'
import { agentInstances, agents } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

type Person = Awaited<ReturnType<typeof signUp>>

function send(options: { as: Person; method: string; path: string; body?: unknown }) {
	const headers = new Headers(options.as.headers)
	headers.set('origin', BASE)
	if (options.body !== undefined) headers.set('content-type', 'application/json')
	return exports.default.fetch(
		new Request(`${BASE}${options.path}`, {
			method: options.method,
			headers,
			body:
				options.body === undefined || typeof options.body === 'string'
					? options.body
					: JSON.stringify(options.body),
		}),
	)
}

async function person(name: string) {
	const signedUp = await signUp(`${name}-${crypto.randomUUID()}@hare.test`)
	const { organizationId } = await requireMember({ auth, headers: signedUp.headers })
	return { ...signedUp, organizationId }
}

async function invite(owner: Awaited<ReturnType<typeof person>>) {
	const response = await send({
		as: owner,
		method: 'POST',
		path: `/api/v1/orgs/${owner.organizationId}/invites`,
	})
	return ((await response.json()) as { id: string }).id
}

const accept = (as: Person, id: string) =>
	send({ as, method: 'POST', path: `/api/v1/invites/${id}/accept` })

const memberships = (organizationId: string, userId: string) =>
	db
		.select()
		.from(member)
		.where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))

/** Joins `guest` to the owner's org and makes it their active one, as the invite page does. */
async function joinAndSwitch(owner: Awaited<ReturnType<typeof person>>, guest: Person) {
	expect((await accept(guest, await invite(owner))).status).toBe(200)
	const switched = await send({
		as: guest,
		method: 'POST',
		path: '/api/auth/organization/set-active',
		body: { organizationId: owner.organizationId },
	})
	expect(switched.status).toBe(200)
	const [row] = await memberships(owner.organizationId, guest.user.id)
	if (!row) throw new Error('not joined')
	return row
}

async function activeOrg(as: Person) {
	const response = await send({ as, method: 'GET', path: '/api/v1/me' })
	expect(response.status).toBe(200)
	return ((await response.json()) as { activeOrganizationId: string | null }).activeOrganizationId
}

describe('accepting invites at the same time', () => {
	it('should add a person once when they accept several links at once, and use up only one', async () => {
		const owner = await person('owner')
		const guest = await person('guest')
		const ids = await Promise.all([invite(owner), invite(owner), invite(owner)])

		const responses = await Promise.all(ids.map((id) => accept(guest, id)))
		expect(responses.map((r) => r.status)).toEqual([200, 200, 200])

		const rows = await memberships(owner.organizationId, guest.user.id)
		expect(rows).toHaveLength(1)
		const statuses = await db
			.select({ status: invitation.status })
			.from(invitation)
			.where(eq(invitation.organizationId, owner.organizationId))
		expect(statuses.filter((s) => s.status === 'accepted')).toHaveLength(1)

		// One removal ends their access.
		const removed = await send({
			as: owner,
			method: 'POST',
			path: '/api/auth/organization/remove-member',
			body: { organizationId: owner.organizationId, memberIdOrEmail: rows[0]?.id },
		})
		expect(removed.status).toBe(200)
		const agents = await send({
			as: guest,
			method: 'GET',
			path: `/api/v1/orgs/${owner.organizationId}/agents`,
		})
		expect(agents.status).toBe(403)
	})

	it('should let only one of two people use a link', async () => {
		const owner = await person('owner')
		const guests = [await person('first'), await person('second')]
		const id = await invite(owner)
		const responses = await Promise.all(guests.map((guest) => accept(guest, id)))
		expect(responses.map((r) => r.status).sort()).toEqual([200, 400])
	})
})

describe('sessions of someone who is no longer a member', () => {
	it('should return a removed member to their own organization', async () => {
		const owner = await person('owner')
		const guest = await person('guest')
		const row = await joinAndSwitch(owner, guest)
		expect(await activeOrg(guest)).toBe(owner.organizationId)

		await send({
			as: owner,
			method: 'POST',
			path: '/api/auth/organization/remove-member',
			body: { memberIdOrEmail: row.id },
		})

		expect(await activeOrg(guest)).toBe(guest.organizationId)
		expect(await activeOrg(owner)).toBe(owner.organizationId)
		expect((await send({ as: guest, method: 'GET', path: '/' })).status).toBe(200)
	})

	it.each(['leave', 'remove-member'])(
		'should give a person a new organization when %s ends their only membership',
		async (action) => {
			const founder = await person('founder')
			const heir = await person('heir')
			const heirRow = await joinAndSwitch(founder, heir)
			const { organizationId } = founder
			const promoted = await send({
				as: founder,
				method: 'POST',
				path: '/api/auth/organization/update-member-role',
				body: { organizationId, memberId: heirRow.id, role: 'owner' },
			})
			expect(promoted.status).toBe(200)
			const [founderRow] = await memberships(organizationId, founder.user.id)
			const ended = await send({
				as: action === 'leave' ? founder : heir,
				method: 'POST',
				path: `/api/auth/organization/${action}`,
				body: { organizationId, memberIdOrEmail: founderRow?.id },
			})
			expect(ended.status).toBe(200)

			const active = await activeOrg(founder)
			expect(active).toBeTruthy()
			expect(active).not.toBe(organizationId)
			const [row] = await memberships(active ?? '', founder.user.id)
			expect(row?.role).toBe('owner')
			expect(await activeOrg(heir)).toBe(organizationId)
		},
	)

	it('should return the other members to their own organization when an org is deleted', async () => {
		const owner = await person('owner')
		const guest = await person('guest')
		await joinAndSwitch(owner, guest)
		const deleted = await send({
			as: owner,
			method: 'POST',
			path: '/api/auth/organization/delete',
			body: { organizationId: owner.organizationId },
		})
		expect(deleted.status).toBe(200)
		expect(await activeOrg(guest)).toBe(guest.organizationId)
	})
})

describe('member roles', () => {
	it('should keep an owner when both owners step down at once', async () => {
		const owner = await person('owner')
		const guest = await person('guest')
		const guestRow = await joinAndSwitch(owner, guest)
		const [ownerRow] = await memberships(owner.organizationId, owner.user.id)
		const setRole = (options: { as: Person; memberId?: string; role: string }) =>
			send({
				as: options.as,
				method: 'POST',
				path: '/api/auth/organization/update-member-role',
				body: {
					organizationId: owner.organizationId,
					memberId: options.memberId,
					role: options.role,
				},
			})
		// The race is not lost every time; each round starts again with two owners.
		for (let round = 0; round < 5; round++) {
			await db
				.update(member)
				.set({ role: 'owner' })
				.where(eq(member.organizationId, owner.organizationId))
			await Promise.all([
				setRole({ as: owner, memberId: ownerRow?.id, role: 'member' }),
				setRole({ as: guest, memberId: guestRow.id, role: 'member' }),
			])
			const rows = await db
				.select({ role: member.role })
				.from(member)
				.where(eq(member.organizationId, owner.organizationId))
			expect(rows.map((r) => r.role)).toContain('owner')
		}
	})

	it('should refuse a list of roles, which the member list cannot return', async () => {
		const owner = await person('owner')
		const guest = await person('guest')
		const row = await joinAndSwitch(owner, guest)
		const setRole = (role: string | string[]) =>
			send({
				as: owner,
				method: 'POST',
				path: '/api/auth/organization/update-member-role',
				body: { organizationId: owner.organizationId, memberId: row.id, role },
			})

		expect((await setRole(['admin', 'member'])).status).toBe(400)
		expect((await setRole('admin')).status).toBe(200)
		const invited = await send({
			as: owner,
			method: 'POST',
			path: '/api/auth/organization/invite-member',
			body: {
				organizationId: owner.organizationId,
				email: 'someone@hare.test',
				role: ['admin', 'member'],
			},
		})
		expect(invited.status).toBe(400)

		const list = await send({
			as: owner,
			method: 'GET',
			path: `/api/v1/orgs/${owner.organizationId}/members`,
		})
		expect(list.status).toBe(200)
		expect((await send({ as: guest, method: 'GET', path: '/api/v1/me' })).status).toBe(200)
	})
})

describe('request bodies', () => {
	it('should answer 400, not 500, when the JSON body is malformed', async () => {
		const owner = await person('owner')
		const response = await send({
			as: owner,
			method: 'POST',
			path: `/api/v1/orgs/${owner.organizationId}/agents`,
			body: '{"name":',
		})
		expect(response.status).toBe(400)
		expect(await response.json()).toEqual({
			error: 'BAD_REQUEST',
			message: 'Expected a JSON body.',
		})
	})
})

describe('threads of someone who is no longer a member', () => {
	const listed = async (agentId: string) =>
		(
			await db
				.select({ name: agentInstances.name })
				.from(agentInstances)
				.where(eq(agentInstances.agentId, agentId))
				.orderBy(agentInstances.name)
		).map((row) => row.name)

	it.each(['remove-member', 'leave', 'delete'])(
		'should be listed for deletion after /organization/%s',
		async (action) => {
			const owner = await person('owner')
			const guest = await person('guest')
			const row = await joinAndSwitch(owner, guest)
			const agentId = `agent-${crypto.randomUUID()}`
			await db.insert(agents).values({
				id: agentId,
				organizationId: owner.organizationId,
				name: 'A',
				templateId: 'assistant',
			})
			const { organizationId } = owner
			const response = await send({
				as: action === 'leave' ? guest : owner,
				method: 'POST',
				path: `/api/auth/organization/${action}`,
				body: {
					organizationId,
					...(action === 'remove-member' ? { memberIdOrEmail: row.id } : {}),
				},
			})
			expect(response.status).toBe(200)
			const both = [`${agentId}.${guest.user.id}`, `${agentId}.${owner.user.id}`].sort()
			expect(await listed(agentId)).toEqual(
				action === 'delete' ? both : [`${agentId}.${guest.user.id}`],
			)
		},
	)
})
