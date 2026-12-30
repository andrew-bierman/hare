// Content report operations: a signed-in member reports a chat message for review.
import { member } from '@hare/data/auth-schema'
import { agents, contentReports } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import * as z from 'zod'
import {
	assertOrganizationScope,
	defineOperation,
	type OperationContext,
	OperationError,
} from './operation'
import { ReportMessageInput } from './schemas'

export const ReportMessageOutput = z.object({
	id: z.string(),
	status: z.string(),
	messageId: z.string(),
	conversationId: z.string(),
	createdAt: z.string(),
})
export type ReportMessageOutput = z.infer<typeof ReportMessageOutput>

/**
 * Resolves the organization a report belongs to: the agent's org when `conversationId` names an agent
 * in this deployment, otherwise the caller's active org. The reporter must be a member of that org.
 */
async function resolveReportOrganization(
	ctx: OperationContext,
	conversationId: string,
): Promise<string> {
	const [agent] = await ctx.db
		.select({
			organizationId: agents.organizationId,
			memberRole: member.role,
		})
		.from(agents)
		.leftJoin(
			member,
			and(
				eq(member.organizationId, agents.organizationId),
				eq(member.userId, ctx.principal.user.id),
			),
		)
		.where(eq(agents.id, conversationId))
		.limit(1)
	if (agent) {
		assertOrganizationScope(ctx.principal, agent.organizationId)
		if (!agent.memberRole)
			throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		return agent.organizationId
	}
	const organizationId =
		ctx.principal.activeOrganizationId ?? ctx.principal.scopedOrganizationId ?? null
	if (!organizationId) {
		throw new OperationError(
			'BAD_REQUEST',
			'An active organization is required to report a message.',
		)
	}
	assertOrganizationScope(ctx.principal, organizationId)
	const [membership] = await ctx.db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.userId, ctx.principal.user.id), eq(member.organizationId, organizationId)))
		.limit(1)
	if (!membership) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	return organizationId
}

export const reportMessageOp = defineOperation({
	name: 'reportMessage',
	summary: 'Report a chat message for moderation review',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'POST', path: '/reports' },
	input: ReportMessageInput,
	output: ReportMessageOutput,
	run: async (ctx, input) => {
		const conversationId = input.conversationId ?? input.agentId
		if (!conversationId) throw new OperationError('BAD_REQUEST', 'Conversation id is required.')
		const organizationId = await resolveReportOrganization(ctx, conversationId)
		const now = new Date(ctx.now?.() ?? Date.now())
		const id = crypto.randomUUID()
		await ctx.db.insert(contentReports).values({
			id,
			organizationId,
			reporterId: ctx.principal.user.id,
			conversationId,
			messageId: input.messageId,
			reason: input.reason,
			details: input.details ? input.details : null,
			status: 'open',
			createdAt: now,
		})
		return {
			id,
			status: 'open',
			messageId: input.messageId,
			conversationId,
			createdAt: now.toISOString(),
		}
	},
})
