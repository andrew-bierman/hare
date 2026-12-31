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
// (ledger charges — `user_id` and `created_by`, including charges posted under a parent agent —
// webhook target/creator, version/skill/agent creators): `removeMember` only
// deletes the member row, so a former member's main instance would otherwise survive with its
// chats, schedules and reminders. Queried before the `agents` row is deleted, since the
// cascades then take the recording rows with it. Isolated run instances
// (`{agentId}.api:{key}.{userId}`) are not enumerable from D1 — their key is random or a hash of
// an idempotency key, and no column records it — so they are left to the gates in `runs.ts` /
// `hare-chat.ts`: every new turn re-reads D1 in `beforeTurn` and is refused once the row is gone,
// and an in-flight turn (or workflow step) finishes once. A cron reminder armed on an isolated
// instance does not re-arm once the agent cannot load, so it cannot fire forever either. Only
// their DO-local data (chats, schedules, workspace files) is retained; uploaded files live in
// the DO workspace, not R2, so destroying the main instances above is what clears them.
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
import { and, eq, isNotNull, or } from 'drizzle-orm'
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
			.select({ userId: ledgerEntries.userId, createdBy: ledgerEntries.createdBy })
			.from(ledgerEntries)
			.where(
				and(
					or(eq(ledgerEntries.agentId, agentId), eq(ledgerEntries.parentAgentId, agentId)),
					or(isNotNull(ledgerEntries.userId), isNotNull(ledgerEntries.createdBy)),
				),
			),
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
	for (const { userId, createdBy } of ledger) {
		if (userId) userIds.add(userId)
		if (createdBy) userIds.add(createdBy)
	}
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
