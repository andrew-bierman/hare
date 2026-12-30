// APNs push-device registration and per-user notification preferences.
// Device tokens are user-scoped credentials: never log them, and never update or delete another
// user's registration through the signed-in user's routes.
import { notificationPreferences, pushDevicePlatforms, pushDevices } from '@hare/data/schema'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { defineOperation, type OperationContext, OperationError } from './operation'

export const PushDevicePlatformSchema = z.enum(pushDevicePlatforms)
export type PushDevicePlatform = z.infer<typeof PushDevicePlatformSchema>

export const PushDeviceSchema = z.object({
	id: z.string(),
	token: z.string(),
	platform: PushDevicePlatformSchema,
	createdAt: z.string(),
	updatedAt: z.string(),
})
export type PushDeviceDto = z.infer<typeof PushDeviceSchema>

export const PushDevicesOutput = z.object({
	devices: z.array(PushDeviceSchema),
})
export type PushDevicesOutput = z.infer<typeof PushDevicesOutput>

export const RegisterPushDeviceInput = z
	.object({
		token: z.string().trim().min(1).max(4096).optional(),
		/** Alias accepted by clients that name the field explicitly. */
		deviceToken: z.string().trim().min(1).max(4096).optional(),
		platform: PushDevicePlatformSchema,
	})
	.refine((input) => Boolean(input.token || input.deviceToken), {
		message: 'Provide the push device token.',
	})
export type RegisterPushDeviceInput = z.infer<typeof RegisterPushDeviceInput>

export const UnregisterPushDeviceInput = z
	.object({
		token: z.string().trim().min(1).max(4096).optional(),
		/** Alias accepted by clients that name the field explicitly. */
		deviceToken: z.string().trim().min(1).max(4096).optional(),
		id: z.string().trim().min(1).optional(),
	})
	.refine((input) => Boolean(input.token || input.deviceToken || input.id), {
		message: 'Provide the push device token or id.',
	})
export type UnregisterPushDeviceInput = z.infer<typeof UnregisterPushDeviceInput>

export const DeletePushDeviceOutput = z.object({
	deleted: z.boolean(),
})
export type DeletePushDeviceOutput = z.infer<typeof DeletePushDeviceOutput>

export const NotificationPreferencesOutput = z.object({
	runCompleted: z.boolean(),
	approvalRequired: z.boolean(),
	scheduledTaskFailed: z.boolean(),
	quietHoursEnabled: z.boolean(),
})
export type NotificationPreferencesDto = z.infer<typeof NotificationPreferencesOutput>

export const UpdateNotificationPreferencesInput = z.object({
	runCompleted: z.boolean().optional(),
	approvalRequired: z.boolean().optional(),
	scheduledTaskFailed: z.boolean().optional(),
	quietHoursEnabled: z.boolean().optional(),
})
export type UpdateNotificationPreferencesInput = z.infer<typeof UpdateNotificationPreferencesInput>

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferencesDto = {
	runCompleted: true,
	approvalRequired: true,
	scheduledTaskFailed: true,
	quietHoursEnabled: false,
}

const EmptyInput = z.void().or(z.undefined())

const PUSH_DEVICE_COLUMNS = {
	id: pushDevices.id,
	token: pushDevices.token,
	platform: pushDevices.platform,
	createdAt: pushDevices.createdAt,
	updatedAt: pushDevices.updatedAt,
} as const

const NOTIFICATION_PREF_COLUMNS = {
	runCompleted: notificationPreferences.runCompleted,
	approvalRequired: notificationPreferences.approvalRequired,
	scheduledTaskFailed: notificationPreferences.scheduledTaskFailed,
	quietHoursEnabled: notificationPreferences.quietHoursEnabled,
} as const

type PushDeviceRow = {
	id: string
	token: string
	platform: PushDevicePlatform
	createdAt: Date
	updatedAt: Date
}

function toPushDevice(row: PushDeviceRow): PushDeviceDto {
	return {
		id: row.id,
		token: row.token,
		platform: row.platform,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	}
}

async function loadPushDevices(ctx: OperationContext): Promise<PushDevicesOutput> {
	const rows = await ctx.db
		.select(PUSH_DEVICE_COLUMNS)
		.from(pushDevices)
		.where(eq(pushDevices.userId, ctx.principal.user.id))
		.orderBy(asc(pushDevices.createdAt))
	return { devices: rows.map(toPushDevice) }
}

export async function loadNotificationPreferences(
	ctx: Pick<OperationContext, 'db' | 'principal'>,
): Promise<NotificationPreferencesDto> {
	const [row] = await ctx.db
		.select(NOTIFICATION_PREF_COLUMNS)
		.from(notificationPreferences)
		.where(eq(notificationPreferences.userId, ctx.principal.user.id))
		.limit(1)
	if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES }
	return row
}

export const listPushDevicesOp = defineOperation({
	name: 'listPushDevices',
	summary: 'List the APNs push devices registered to the signed-in user',
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/me/push-devices' },
	input: EmptyInput,
	output: PushDevicesOutput,
	run: (ctx) => loadPushDevices(ctx),
})

export const registerPushDeviceOp = defineOperation({
	name: 'registerPushDevice',
	summary: 'Register or refresh an APNs device token for the signed-in user',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/me/push-devices' },
	input: RegisterPushDeviceInput,
	output: PushDeviceSchema,
	run: async (ctx, input) => {
		const token = input.token ?? input.deviceToken
		if (!token) throw new OperationError('BAD_REQUEST', 'Provide the push device token.')
		const [saved] = await ctx.db
			.insert(pushDevices)
			.values({
				id: crypto.randomUUID(),
				userId: ctx.principal.user.id,
				platform: input.platform,
				token,
			})
			.onConflictDoUpdate({
				target: pushDevices.token,
				set: {
					platform: input.platform,
					updatedAt: new Date(),
				},
				setWhere: eq(pushDevices.userId, ctx.principal.user.id),
			})
			.returning(PUSH_DEVICE_COLUMNS)
		if (!saved) {
			throw new OperationError(
				'CONFLICT',
				'This push device token is already registered to another user.',
			)
		}
		return toPushDevice(saved)
	},
})

export const unregisterPushDeviceOp = defineOperation({
	name: 'unregisterPushDevice',
	summary: 'Remove an APNs push device owned by the signed-in user',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/me/push-devices' },
	input: UnregisterPushDeviceInput,
	output: DeletePushDeviceOutput,
	run: async (ctx, input) => {
		const token = input.token ?? input.deviceToken
		const match = input.id
			? eq(pushDevices.id, input.id)
			: token
				? eq(pushDevices.token, token)
				: undefined
		const deleted = await ctx.db
			.delete(pushDevices)
			.where(and(eq(pushDevices.userId, ctx.principal.user.id), match))
			.returning({ id: pushDevices.id })
		if (deleted.length === 0) throw new OperationError('NOT_FOUND', 'No such push device.')
		return { deleted: true }
	},
})

export const getNotificationPreferencesOp = defineOperation({
	name: 'getNotificationPreferences',
	summary: 'Get the signed-in user APNs notification preferences',
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/me/notification-preferences' },
	input: EmptyInput,
	output: NotificationPreferencesOutput,
	run: (ctx) => loadNotificationPreferences(ctx),
})

export const updateNotificationPreferencesOp = defineOperation({
	name: 'updateNotificationPreferences',
	summary: 'Update the signed-in user APNs notification preferences',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'PUT', path: '/me/notification-preferences' },
	input: UpdateNotificationPreferencesInput,
	output: NotificationPreferencesOutput,
	run: async (ctx, input) => {
		const now = new Date(ctx.now?.() ?? Date.now())
		const insertValues: NotificationPreferencesDto = {
			runCompleted: input.runCompleted ?? DEFAULT_NOTIFICATION_PREFERENCES.runCompleted,
			approvalRequired: input.approvalRequired ?? DEFAULT_NOTIFICATION_PREFERENCES.approvalRequired,
			scheduledTaskFailed:
				input.scheduledTaskFailed ?? DEFAULT_NOTIFICATION_PREFERENCES.scheduledTaskFailed,
			quietHoursEnabled:
				input.quietHoursEnabled ?? DEFAULT_NOTIFICATION_PREFERENCES.quietHoursEnabled,
		}
		const updateSet: Partial<NotificationPreferencesDto> & { updatedAt: Date } = {
			updatedAt: now,
			...(input.runCompleted !== undefined ? { runCompleted: input.runCompleted } : {}),
			...(input.approvalRequired !== undefined ? { approvalRequired: input.approvalRequired } : {}),
			...(input.scheduledTaskFailed !== undefined
				? { scheduledTaskFailed: input.scheduledTaskFailed }
				: {}),
			...(input.quietHoursEnabled !== undefined
				? { quietHoursEnabled: input.quietHoursEnabled }
				: {}),
		}
		const [saved] = await ctx.db
			.insert(notificationPreferences)
			.values({
				userId: ctx.principal.user.id,
				...insertValues,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: notificationPreferences.userId,
				set: updateSet,
			})
			.returning(NOTIFICATION_PREF_COLUMNS)
		if (!saved) return insertValues
		return saved
	},
})

// Common alternative operation names.
export const deletePushDeviceOp = unregisterPushDeviceOp
export const removePushDeviceOp = unregisterPushDeviceOp
export const setNotificationPreferencesOp = updateNotificationPreferencesOp
