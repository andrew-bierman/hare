// Internal Workers RPC handler for deleting an agent's Durable Object state.
// Every member has their own HareChat instance named `{agentId}.{userId}`; destroying each one
// drops its tables, clears its alarm (schedules and reminders), disposes its connections (live voice
// sessions) and wipes its sub-agent facets and workspace files, so nothing keeps running or
// spending after the agent's D1 row goes. `_cf_scheduleDestroy()` is the Agents SDK's own
// teardown for RPC callers: it marks the instance condemned and fires an immediate alarm that
// runs `destroy()` (dropping tables, clearing schedules/reminders, disposing live voice
// sessions and wiping sub-agent facets and workspace files), instead of aborting the isolate
// mid-call the way a direct `destroy()` does.
//
// The user set is the union of current members and every user D1 still records for the agent
// (ledger charges, webhook target/creator, version/skill/agent creators): `removeMember` only
// deletes the member row, so a former member's main instance would otherwise survive with its
// chats, schedules and reminders. Queried before the `agents` row is deleted, since the
// cascades then take the recording rows with it. Isolated run instances
// (`{agentId}.api:{key}.{userId}`) are not enumerable from D1 — their key is random or a hash of
// an idempotency key, and no column records it — so they are left to the gates in `runs.ts` /
// `hare-chat.ts`: no new turn starts once the row is gone, and an in-flight turn finishes once.
import { createDb, loadAgentAccess } from '@hare/data'
import { member } from '@hare/data/auth-schema'
import { connectInstanceName } from '@hare/data/connect'
import {
	agentSkills,
	agentVersions,
	agentWebhookEndpoints,
	agents,
	ledgerEntries,
} from '@hare/data/schema'
import { and, eq, isNotNull } from 'drizzle-orm'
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

/** Destroys per chunk so hundreds of users stay within the subrequest budget. */
const DESTROY_CHUNK = 25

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
	const [members, ledger, webhook, agentRow, versions, skills] = await Promise.all([
		db.select({ userId: member.userId }).from(member).where(eq(member.organizationId, orgId)),
		db
			.select({ userId: ledgerEntries.userId })
			.from(ledgerEntries)
			.where(and(eq(ledgerEntries.agentId, agentId), isNotNull(ledgerEntries.userId))),
		db
			.select({
				targetUserId: agentWebhookEndpoints.targetUserId,
				createdBy: agentWebhookEndpoints.createdBy,
			})
			.from(agentWebhookEndpoints)
			.where(eq(agentWebhookEndpoints.agentId, agentId)),
		db.select({ createdBy: agents.createdBy }).from(agents).where(eq(agents.id, agentId)),
		db
			.select({ createdBy: agentVersions.createdBy })
			.from(agentVersions)
			.where(eq(agentVersions.agentId, agentId)),
		db
			.select({ createdBy: agentSkills.createdBy })
			.from(agentSkills)
			.where(eq(agentSkills.agentId, agentId)),
	])
	const userIds = new Set<string>()
	for (const { userId } of members) userIds.add(userId)
	for (const { userId } of ledger) if (userId) userIds.add(userId)
	for (const row of webhook) {
		userIds.add(row.targetUserId)
		if (row.createdBy) userIds.add(row.createdBy)
	}
	for (const { createdBy } of [...agentRow, ...versions, ...skills]) {
		if (createdBy) userIds.add(createdBy)
	}
	// Destroy every instance, even if one fails, so a retry only has to finish the stragglers.
	let failures = 0
	for (let i = 0; i < userIds.size; i += DESTROY_CHUNK) {
		const results = await Promise.allSettled(
			[...userIds]
				.slice(i, i + DESTROY_CHUNK)
				.map(async (userId) =>
					(
						await getAgentByName(env.HareChat, connectInstanceName(agentId, userId))
					)._cf_scheduleDestroy(),
				),
		)
		failures += results.filter((r) => r.status === 'rejected').length
	}
	if (failures > 0) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: `Could not destroy ${failures} of ${userIds.size} agent instance(s).`,
		}
	}
	return { ok: true, result: { destroyed: userIds.size } }
}
