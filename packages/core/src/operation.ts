// Core operations layer: framework-agnostic authorization, validation, and typed errors.
import type { Db } from '@hare/data'
import { member } from '@hare/data/auth-schema'
import type { Capability } from '@hare/definition'
import type { HareMode, ModelSearch } from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'

export type OperationErrorStatus =
	'BAD_REQUEST' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'

export const OPERATION_ERROR_HTTP: Record<OperationErrorStatus, number> = {
	BAD_REQUEST: 400,
	UNAUTHORIZED: 401,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	CONFLICT: 409,
}

export class OperationError extends Error {
	readonly status: OperationErrorStatus
	readonly httpStatus: number

	constructor(status: OperationErrorStatus, message: string) {
		super(message)
		this.name = 'OperationError'
		this.status = status
		this.httpStatus = OPERATION_ERROR_HTTP[status]
	}
}

import type { OrgRole } from './schemas'

export type { OrgRole }

export interface Principal {
	user: { id: string; name: string; email: string; image: string | null }
	/** Asked only by platform-admin operations, so other requests skip the lookup. */
	isPlatformAdmin: () => Promise<boolean>
}

export type Permission =
	{ kind: 'user' } | { kind: 'org'; roles?: OrgRole[] } | { kind: 'platformAdmin' }

export interface OperationDeps {
	db: Db
	ai?: ModelSearch
	background?: (promise: Promise<unknown>) => void
	live?: ReadonlySet<Capability>
	/** Request hostname for blocking MCP URLs pointing back at hare itself. */
	hareHost?: string
	mode?: HareMode
	now?: () => number
}

export interface OperationContext extends OperationDeps {
	principal: Principal
	org?: { id: string; role: OrgRole }
}

export interface Operation<
	TInput extends z.ZodTypeAny = z.ZodTypeAny,
	TOutput extends z.ZodTypeAny = z.ZodTypeAny,
	TResult = z.infer<TOutput>,
> {
	name: string
	summary: string
	permission: Permission
	input: TInput
	output?: TOutput
	run: (ctx: OperationContext, input: z.infer<TInput>) => Promise<TResult>
}

export function defineOperation<
	TInput extends z.ZodTypeAny,
	TOutput extends z.ZodTypeAny = z.ZodTypeAny,
	TResult = z.infer<TOutput>,
>(op: Operation<TInput, TOutput, TResult>) {
	return op
}

export async function authorize(
	deps: Pick<OperationDeps, 'db'>,
	principal: Principal | null,
	permission: Permission,
	orgId?: string,
): Promise<{ principal: Principal; org?: { id: string; role: OrgRole } }> {
	if (!principal) throw new OperationError('UNAUTHORIZED', 'Sign in first.')
	if (permission.kind === 'user') return { principal }
	if (permission.kind === 'platformAdmin') {
		if (!(await principal.isPlatformAdmin()))
			throw new OperationError('FORBIDDEN', 'Platform admins only.')
		return { principal }
	}
	if (!orgId) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	const [row] = await deps.db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.userId, principal.user.id), eq(member.organizationId, orgId)))
		.limit(1)
	if (!row) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	const role = row.role as OrgRole
	if (permission.roles && !permission.roles.includes(role))
		throw new OperationError('FORBIDDEN', 'Your role cannot do this.')
	return { principal, org: { id: orgId, role } }
}

export async function invoke<TInput extends z.ZodTypeAny, TOutput extends z.ZodTypeAny, TResult>(
	op: Operation<TInput, TOutput, TResult>,
	deps: OperationDeps,
	principal: Principal | null,
	rawInput: unknown,
	orgId?: string,
): Promise<TResult> {
	// Authorize first: callers without access learn nothing about the input schema.
	const auth = await authorize(deps, principal, op.permission, orgId)
	const parsed = op.input.safeParse(rawInput)
	if (!parsed.success) {
		const message = parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid input.'
		throw new OperationError('BAD_REQUEST', message)
	}
	return op.run({ ...deps, ...auth }, parsed.data)
}
