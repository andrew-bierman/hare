// Internal Workers RPC handlers that destroy Durable Object instances, for deleting an agent or an account.
// Every member has their own HareChat instance named `{agentId}.{userId}`, and every API run and workflow
// step has an isolated one (`{agentId}.api:{key}.{userId}`) listed in `agent_instances`. Destroying one drops
// its tables, clears its alarm (schedules and reminders), disposes its connections (live voice sessions) and
// wipes its sub-agent facets and workspace files, so nothing is kept, keeps running or spends after the
// agent's D1 row goes. `_cf_scheduleDestroy()` is the Agents SDK's own teardown for RPC callers: it marks the
// instance condemned in its storage and sets an alarm that runs `destroy()`. The mark survives a teardown
// that is cut short, so once the call returns the instance will be wiped, about a second later.
//
// Isolated instances created before `agent_instances` existed are listed nowhere. A workflow step's can
// still be named from the member thread that ran the workflow; an API run's cannot.
import {
	type AgentInstance,
	createDb,
	listedInstances,
	listForDestruction,
	loadAgentAccess,
	organizationThreads,
	orphanedInstances,
	unlistInstances,
} from '@hare/data'
import { getAgentByName } from 'agents'
import { z } from 'zod'
import { describeError } from './describe-error'

const AgentInput = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
})
const InstancesInput = z.object({ names: z.array(z.string().min(1)).max(1_000) })

export type DestroyAgentInstancesRpcInput = z.input<typeof AgentInput>
export type DestroyInstancesRpcInput = z.input<typeof InstancesInput>

export type DestroyAgentInstancesRpcResponse =
	| { ok: true; result: { destroyed: number } }
	| { ok: false; status: 'BAD_REQUEST' | 'NOT_FOUND'; message: string }

/** Destroys per chunk so hundreds of users stay within the subrequest budget. */
const DESTROY_CHUNK = 25

const badRequest = (error: z.ZodError) =>
	({
		ok: false,
		status: 'BAD_REQUEST',
		message: error.issues.map((i) => i.message).join('; ') || 'Invalid request.',
	}) as const

/** Condemns one instance and returns the isolated instances its workflow steps ran in. */
async function destroyInstance(env: Env, name: string): Promise<string[]> {
	const instance = await getAgentByName(env.HareChat, name)
	// First, while it still knows its runs: a Workflow left going would call the instance back to life.
	const steps: AgentInstance[] = await instance.endWorkflowRuns()
	// Listed before the thread that names them goes, so a failure in between cannot lose them.
	await listForDestruction(createDb(env.DB), steps)
	// Best effort: nothing about revoking keeps the instance from being destroyed.
	await instance.revokeMcpAccess().catch((error: unknown) => {
		console.error('Could not revoke connected accounts', describeError(error))
	})
	await instance._cf_scheduleDestroy()
	return steps.map((step) => step.name)
}

/** Destroys the named instances and takes each off the list as it goes, so a retry has only the rest to do. */
async function destroyAll(
	env: Env,
	names: readonly string[],
): Promise<DestroyAgentInstancesRpcResponse> {
	const db = createDb(env.DB)
	const seen = new Set(names)
	let pending = [...seen]
	let failures = 0
	while (pending.length > 0) {
		const chunk = pending.slice(0, DESTROY_CHUNK)
		pending = pending.slice(DESTROY_CHUNK)
		const results = await Promise.allSettled(chunk.map((name) => destroyInstance(env, name)))
		const destroyed: string[] = []
		results.forEach((result, i) => {
			if (result.status === 'rejected') {
				failures += 1
				console.error('Destroying an agent instance failed', describeError(result.reason))
				return
			}
			destroyed.push(chunk[i]!)
			for (const name of result.value) {
				if (seen.has(name)) continue
				seen.add(name)
				pending.push(name)
			}
		})
		await unlistInstances(db, destroyed)
	}
	if (failures > 0) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: `Could not destroy ${failures} of ${seen.size} agent instance(s).`,
		}
	}
	return { ok: true, result: { destroyed: seen.size } }
}

/** Destroys every instance of one agent. */
export async function destroyAgentInstancesRpc(
	input: DestroyAgentInstancesRpcInput,
	env: Env,
): Promise<DestroyAgentInstancesRpcResponse> {
	const parsed = AgentInput.safeParse(input)
	if (!parsed.success) return badRequest(parsed.error)
	const { orgId, agentId } = parsed.data
	const db = createDb(env.DB)
	const agent = await loadAgentAccess(db, { agentId, organizationId: orgId })
	if (!agent) return { ok: false, status: 'NOT_FOUND', message: 'Agent not found.' }
	const [threads, isolated] = await Promise.all([
		organizationThreads(db, { organizationId: orgId, agentId }),
		listedInstances(db, { agentId }),
	])
	return destroyAll(env, [...threads.map((thread) => thread.name), ...isolated])
}

/** Destroys instances by name. The caller has decided whose they are: account deletion, from its own list. */
export async function destroyInstancesRpc(
	input: DestroyInstancesRpcInput,
	env: Env,
): Promise<DestroyAgentInstancesRpcResponse> {
	const parsed = InstancesInput.safeParse(input)
	return parsed.success ? destroyAll(env, parsed.data.names) : badRequest(parsed.error)
}

/** Instances destroyed per cron run. */
const ORPHANS_PER_RUN = 200

/** Finishes what a deletion that failed, and was never retried, left behind. */
export async function destroyOrphanedInstances(env: Env) {
	const names = await orphanedInstances(createDb(env.DB), ORPHANS_PER_RUN)
	if (names.length === 0) return
	const result = await destroyAll(env, names)
	if (!result.ok) throw new Error(result.message)
}
