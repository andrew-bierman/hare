import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createOrRotateWebhookEndpointOp,
	deleteWebhookEndpointOp,
	invoke,
	OperationError,
	type Principal,
} from '@hare/core'
import { createDb, type Db } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents } from '@hare/data/schema'
import { beforeAll, describe, expect, it } from 'vitest'

const db = createDb(env.DB)

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

/** A `db` whose every UPDATE waits for `before` to finish first: another request got in between read and write. */
function racing(real: Db, before: () => Promise<unknown>): Db {
	const wrap = <T extends object>(target: T): T =>
		new Proxy(target, {
			get(t, prop) {
				const value = Reflect.get(t, prop, t)
				if (prop === 'then') {
					return (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
						before().then(() => (value as PromiseLike<unknown>['then']).call(t, resolve, reject))
				}
				if (typeof value !== 'function') return value
				return (...args: unknown[]) => {
					const result = value.apply(t, args)
					return result && typeof result === 'object' ? wrap(result) : result
				}
			},
		})
	return new Proxy(real, {
		get(t, prop) {
			const value = Reflect.get(t, prop, t)
			if (prop !== 'update') return typeof value === 'function' ? value.bind(t) : value
			return (...args: unknown[]) => wrap(value.apply(t, args))
		},
	})
}

describe('createOrRotateWebhookEndpoint when the endpoint is deleted mid-rotation', () => {
	it('does not hand out a secret that no endpoint verifies', async () => {
		const id = crypto.randomUUID().slice(0, 8)
		const userId = `u_${id}`
		const orgId = `org_${id}`
		const agentId = `agent_${id}`
		const now = new Date()
		await db.insert(user).values({
			id: userId,
			name: 'Race Test',
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		})
		await db
			.insert(organization)
			.values({ id: orgId, name: 'Race Org', slug: `race-${id}`, createdAt: now })
		await db.insert(member).values({
			id: `mem_${id}`,
			organizationId: orgId,
			userId,
			role: 'owner',
			createdAt: now,
		})
		await db.insert(agents).values({
			id: agentId,
			organizationId: orgId,
			name: 'Race Agent',
			templateId: 'assistant',
			templateVersion: 1,
			status: 'active',
			createdBy: userId,
			createdAt: now,
		})
		const principal: Principal = {
			user: { id: userId, name: 'Race Test', email: `${userId}@example.test`, image: null },
			isPlatformAdmin: async () => false,
		}
		const deps = { db, webhookKek: env.WEBHOOK_KEK }
		await invoke(createOrRotateWebhookEndpointOp, deps, principal, { agentId }, orgId)

		const rotating = invoke(
			createOrRotateWebhookEndpointOp,
			{
				...deps,
				db: racing(db, () =>
					invoke(deleteWebhookEndpointOp, deps, principal, { agentId }, orgId).then(() => {}),
				),
			},
			principal,
			{ agentId },
			orgId,
		)
		const error = await rotating.then(
			() => null,
			(e: unknown) => e,
		)
		expect(error).toBeInstanceOf(OperationError)
		expect((error as OperationError).status).toBe('CONFLICT')
	})
})
