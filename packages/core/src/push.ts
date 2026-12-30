// Web Push operations: subscribe/unsubscribe, preferences, and status. The VAPID private key
// lives only on hare-agents (never sent to clients); hare-web returns only the public key.
import { pushSubscriptions } from '@hare/data/schema'
import { mcpUrlProblem } from '@hare/definition'
import { validatePushSubscriptionKeys } from '@hare/kit'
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

const PUSH_STATUS_COLUMNS = {
	endpoint: pushSubscriptions.endpoint,
	enabled: pushSubscriptions.enabled,
	preview: pushSubscriptions.preview,
	updatedAt: pushSubscriptions.updatedAt,
} as const

type PushStatusRow = {
	endpoint: string
	enabled: boolean
	preview: boolean
	updatedAt: Date
}

function formatPushStatus(ctx: OperationContext, rows: readonly PushStatusRow[]): PushStatus {
	return {
		publicKey: ctx.vapidPublicKey ?? null,
		subscriptions: rows.map((row) => ({
			endpoint: row.endpoint,
			enabled: row.enabled,
			preview: row.preview,
			updatedAt: row.updatedAt.getTime(),
		})),
	}
}

function selectUserPushSubscriptions(ctx: OperationContext) {
	return ctx.db
		.select(PUSH_STATUS_COLUMNS)
		.from(pushSubscriptions)
		.where(eq(pushSubscriptions.userId, ctx.principal.user.id))
		.orderBy(asc(pushSubscriptions.createdAt))
}

async function loadPushStatus(ctx: OperationContext): Promise<PushStatus> {
	return formatPushStatus(ctx, await selectUserPushSubscriptions(ctx))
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

		const [savedRows, allRows] = await ctx.db.batch([
			ctx.db
				.insert(pushSubscriptions)
				.values({
					id: crypto.randomUUID(),
					userId: ctx.principal.user.id,
					endpoint: input.endpoint,
					p256dh: input.p256dh,
					auth: input.auth,
				})
				.onConflictDoUpdate({
					target: pushSubscriptions.endpoint,
					set: {
						p256dh: input.p256dh,
						auth: input.auth,
						enabled: true,
						updatedAt: new Date(),
					},
					setWhere: eq(pushSubscriptions.userId, ctx.principal.user.id),
				})
				.returning({ id: pushSubscriptions.id }),
			selectUserPushSubscriptions(ctx),
		])
		if (savedRows.length === 0) {
			throw new OperationError(
				'CONFLICT',
				'This push endpoint is already registered to another user.',
			)
		}
		return formatPushStatus(ctx, allRows)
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
		const [deleted, remaining] = await ctx.db.batch([
			ctx.db
				.delete(pushSubscriptions)
				.where(
					and(
						eq(pushSubscriptions.endpoint, input.endpoint),
						eq(pushSubscriptions.userId, ctx.principal.user.id),
					),
				)
				.returning({ id: pushSubscriptions.id }),
			selectUserPushSubscriptions(ctx),
		])
		if (deleted.length === 0) throw new OperationError('NOT_FOUND', 'No such push subscription.')
		return formatPushStatus(ctx, remaining)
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
			const [updated, allRows] = await ctx.db.batch([
				ctx.db
					.update(pushSubscriptions)
					.set(patch)
					.where(
						and(
							eq(pushSubscriptions.userId, ctx.principal.user.id),
							eq(pushSubscriptions.endpoint, input.endpoint),
						),
					)
					.returning({ id: pushSubscriptions.id }),
				selectUserPushSubscriptions(ctx),
			])
			if (updated.length === 0) {
				throw new OperationError('NOT_FOUND', 'No such push subscription.')
			}
			return formatPushStatus(ctx, allRows)
		}
		const updatedRows = await ctx.db
			.update(pushSubscriptions)
			.set(patch)
			.where(eq(pushSubscriptions.userId, ctx.principal.user.id))
			.returning({
				...PUSH_STATUS_COLUMNS,
				createdAt: pushSubscriptions.createdAt,
			})
		updatedRows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
		return formatPushStatus(ctx, updatedRows)
	},
})
