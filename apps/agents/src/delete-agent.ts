// Internal Workers RPC handler for deleting an agent's Durable Object state.
// Every member has their own HareChat instance named `{agentId}.{userId}`; destroying each one
// drops its tables, clears its alarm (schedules and reminders), disposes its connections (live voice
// sessions) and wipes its sub-agent facets and workspace files, so nothing keeps running or
// spending after the agent's D1 row goes. `_cf_scheduleDestroy()` is the Agents SDK's own
// teardown for RPC callers: it marks the instance condemned and fires an immediate alarm that
// runs `destroy()` (dropping tables, clearing schedules/reminders, disposing live voice
// sessions and wiping sub-agent facets and workspace files), instead of aborting the isolate
// mid-call the way a direct `destroy()` does.
import { createDb, loadAgentAccess } from '@hare/data'
import { member } from '@hare/data/auth-schema'
import { connectInstanceName } from '@hare/data/connect'
import { eq } from 'drizzle-orm'
import { getAgentByName } from 'agents'
import { z } from 'zod'

const InternalInput = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
})

export type DestroyAgentInstancesRpcInput = z.input<typeof InternalInput>

export type DestroyAgentInstancesRpcResponse =
	| { ok: true; result: { destroyed: number } }
	| { ok: false; status: 'BAD_REQUEST' | 'NOT_FOUND'; message: string }

export async function destroyAgentInstancesRpc(
	input: DestroyAgentInstancesRpcInput,
	env: Env,
): Promise<DestroyAgentInstancesRpcResponse> {
	const parsed = InternalInput.safeParse(input)
	if (!parsed.success) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid request.',
		}
	}
	const { orgId, agentId } = parsed.data
	const db = createDb(env.DB)
	const agent = await loadAgentAccess(db, { agentId, organizationId: orgId })
	if (!agent) return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	const members = await db
		.select({ userId: member.userId })
		.from(member)
		.where(eq(member.organizationId, orgId))
	// Destroy every instance, even if one fails, so a retry only has to finish the stragglers.
	const results = await Promise.allSettled(
		members.map(async ({ userId }) =>
			(
				await getAgentByName(env.HareChat, connectInstanceName(agentId, userId))
			)._cf_scheduleDestroy(),
		),
	)
	const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
	if (failures.length > 0) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: `Could not destroy ${failures.length} of ${results.length} agent instance(s).`,
		}
	}
	return { ok: true, result: { destroyed: results.length } }
}
