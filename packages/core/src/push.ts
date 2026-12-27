// Web Push operations: subscribe/unsubscribe, preferences, status, and the test push. The VAPID
// private key lives only on hare-agents (never sent to clients); hare-web returns only the public key.
import { pushSubscriptions } from '@hare/data/schema'
import { mcpUrlProblem } from '@hare/definition'
import {
	enforceWeightedRateLimit,
	RATE_LIMIT_MESSAGE,
	resolveWeightedRateLimitStatus,
	validatePushSubscriptionKeys,
} from '@hare/kit'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { defineOperation, type OperationContext, OperationError } from './operation'

export const PushSubscriptionInput = z.object({
	endpoint: z.string().url(),
	p256dh: z.string().min(1),
	auth: z.string().min(1),
})
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInput>

export const UnsubscribePushInput = z.object({
	endpoint: z.string().url(),
})
export type UnsubscribePushInput = z.infer<typeof UnsubscribePushInput>

export const PushStatusOutput = z.object({
	publicKey: z.string().nullable(),
	/** The effective test-push limit, so the settings show what the server enforces. */
	testPush: z.object({
		/** Whether the limit is enforced at all (the binding is bound and the kill switch is on). */
		active: z.boolean(),
		/** Test pushes one user may send per window. */
		maxCalls: z.number(),
		/** The window length in seconds. */
		windowSeconds: z.number(),
	}),
	subscriptions: z.array(
		z.object({
			endpoint: z.string(),
			enabled: z.boolean(),
			preview: z.boolean(),
			updatedAt: z.number(),
		}),
	),
})
export type PushStatus = z.infer<typeof PushStatusOutput>

export const PushPreferenceInput = z.object({
	endpoint: z.string().url().optional(),
	enabled: z.boolean().optional(),
	preview: z.boolean().optional(),
})
export type PushPreferenceInput = z.infer<typeof PushPreferenceInput>

export const SendTestPushOutput = z.object({
	/** Devices the notification was addressed to. */
	targeted: z.number(),
	/** Devices that accepted the notification. */
	delivered: z.number(),
	/** Dead endpoints removed while sending. */
	pruned: z.number(),
})
export type SendTestPush = z.infer<typeof SendTestPushOutput>

const EmptyInput = z.void().or(z.undefined())

/** Validates a Web Push endpoint URL against SSRF (https, public DNS, not hare or Cloudflare API). */
export function pushEndpointProblem(
	endpoint: string,
	options: { hareHosts: readonly string[] },
): string | null {
	const problem = mcpUrlProblem(endpoint, options)
	if (!problem) return null
	if (problem === 'An MCP server cannot be hare itself') {
		return 'Push endpoint cannot be hare itself'
	}
	return `Invalid push endpoint: ${problem}`
}

async function loadPushStatus(ctx: OperationContext): Promise<PushStatus> {
	const rows = await ctx.db
		.select()
		.from(pushSubscriptions)
		.where(eq(pushSubscriptions.userId, ctx.principal.user.id))
		.orderBy(asc(pushSubscriptions.createdAt))
	return {
		publicKey: ctx.vapidPublicKey ?? null,
		testPush: resolveWeightedRateLimitStatus({
			env: ctx.rateLimitEnv ?? {},
			policy: 'push_test',
		}),
		subscriptions: rows.map((row) => ({
			endpoint: row.endpoint,
			enabled: row.enabled,
			preview: row.preview,
			updatedAt: row.updatedAt.getTime(),
		})),
	}
}

export const getPushStatusOp = defineOperation({
	name: 'getPushStatus',
	summary: "Get the VAPID public key and this user's Web Push subscriptions",
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/push' },
	input: EmptyInput,
	output: PushStatusOutput,
	run: (ctx) => loadPushStatus(ctx),
})

export const subscribePushOp = defineOperation({
	name: 'subscribePush',
	summary: 'Save a Web Push subscription for the signed-in user',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/push/subscriptions' },
	input: PushSubscriptionInput,
	output: PushStatusOutput,
	run: async (ctx, input) => {
		const urlProblem = pushEndpointProblem(input.endpoint, { hareHosts: ctx.hareHosts ?? [] })
		if (urlProblem) throw new OperationError('BAD_REQUEST', urlProblem)
		const keyProblem = await validatePushSubscriptionKeys({
			p256dh: input.p256dh,
			auth: input.auth,
		})
		if (keyProblem) throw new OperationError('BAD_REQUEST', keyProblem)

		const existing = await ctx.db
			.select()
			.from(pushSubscriptions)
			.where(eq(pushSubscriptions.endpoint, input.endpoint))
			.limit(1)
		if (existing[0] && existing[0].userId !== ctx.principal.user.id) {
			throw new OperationError(
				'CONFLICT',
				'This push endpoint is already registered to another user.',
			)
		}
		if (existing[0]) {
			await ctx.db
				.update(pushSubscriptions)
				.set({
					p256dh: input.p256dh,
					auth: input.auth,
					enabled: true,
					updatedAt: new Date(),
				})
				.where(eq(pushSubscriptions.id, existing[0].id))
		} else {
			await ctx.db.insert(pushSubscriptions).values({
				id: crypto.randomUUID(),
				userId: ctx.principal.user.id,
				endpoint: input.endpoint,
				p256dh: input.p256dh,
				auth: input.auth,
			})
		}
		return loadPushStatus(ctx)
	},
})

export const unsubscribePushOp = defineOperation({
	name: 'unsubscribePush',
	summary: 'Remove a Web Push subscription owned by the signed-in user',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/push/subscriptions' },
	input: UnsubscribePushInput,
	output: PushStatusOutput,
	run: async (ctx, input) => {
		const deleted = await ctx.db
			.delete(pushSubscriptions)
			.where(
				and(
					eq(pushSubscriptions.endpoint, input.endpoint),
					eq(pushSubscriptions.userId, ctx.principal.user.id),
				),
			)
			.returning()
		if (deleted.length === 0) throw new OperationError('NOT_FOUND', 'No such push subscription.')
		return loadPushStatus(ctx)
	},
})

export const sendTestPushOp = defineOperation({
	name: 'sendTestPush',
	summary: "Send one test notification to the signed-in user's own push subscriptions",
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/push/test' },
	input: EmptyInput,
	output: SendTestPushOutput,
	run: async (ctx) => {
		if (!ctx.vapidPublicKey || !ctx.sendTestPush) {
			throw new OperationError('BAD_REQUEST', 'Push notifications are not configured.')
		}
		// The user id comes from the session, never from the request, so a test push can only
		// ever reach the caller's own devices.
		const limited = await enforceWeightedRateLimit({
			env: ctx.rateLimitEnv ?? {},
			policy: 'push_test',
			userId: ctx.principal.user.id,
		})
		if (limited) {
			throw new OperationError('TOO_MANY_REQUESTS', RATE_LIMIT_MESSAGE, {
				'retry-after': String(limited.retryAfterSeconds),
			})
		}
		const rows = await ctx.db
			.select({ id: pushSubscriptions.id })
			.from(pushSubscriptions)
			.where(
				and(
					eq(pushSubscriptions.userId, ctx.principal.user.id),
					eq(pushSubscriptions.enabled, true),
				),
			)
		if (rows.length === 0) {
			throw new OperationError('BAD_REQUEST', 'No device is subscribed to notifications yet.')
		}
		const result = await ctx.sendTestPush({
			userId: ctx.principal.user.id,
			subscriptionIds: rows.map((row) => row.id),
			title: 'Hare',
			body: 'This is a test notification from Hare.',
			url: '/',
		})
		return { targeted: rows.length, delivered: result.delivered, pruned: result.pruned }
	},
})

export const setPushPreferenceOp = defineOperation({
	name: 'setPushPreference',
	summary: 'Toggle Web Push notifications and/or message previews for the signed-in user',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'PATCH', path: '/push/preferences' },
	input: PushPreferenceInput,
	output: PushStatusOutput,
	run: async (ctx, input) => {
		if (input.enabled === undefined && input.preview === undefined) {
			throw new OperationError('BAD_REQUEST', 'Set enabled and/or preview.')
		}
		const patch: { enabled?: boolean; preview?: boolean; updatedAt: Date } = {
			updatedAt: new Date(),
		}
		if (input.enabled !== undefined) patch.enabled = input.enabled
		if (input.preview !== undefined) patch.preview = input.preview

		if (input.endpoint !== undefined) {
			const updated = await ctx.db
				.update(pushSubscriptions)
				.set(patch)
				.where(
					and(
						eq(pushSubscriptions.userId, ctx.principal.user.id),
						eq(pushSubscriptions.endpoint, input.endpoint),
					),
				)
				.returning()
			if (updated.length === 0) {
				throw new OperationError('NOT_FOUND', 'No such push subscription.')
			}
		} else {
			await ctx.db
				.update(pushSubscriptions)
				.set(patch)
				.where(eq(pushSubscriptions.userId, ctx.principal.user.id))
		}
		return loadPushStatus(ctx)
	},
})
