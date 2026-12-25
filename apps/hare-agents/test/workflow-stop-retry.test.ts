import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import type { WorkflowRpcResponse, WorkflowRunView } from '@hare/definition'
import { expect, it, vi } from 'vitest'
import { definition, ledgerOf, seedAgent, seedBillingOrg } from './helpers'
import { SLOW_WORD } from './stub'

const rpc = exports.default
const USER = 'user-stop-retry'

function viewOf(res: WorkflowRpcResponse<WorkflowRunView>) {
	if (!res.ok) throw new Error(`${res.status}: ${res.message}`)
	return JSON.parse(res.resultJson) as WorkflowRunView
}

// The run goes on after a `continue` step fails, so the retry happens while the run is still active.
it('should stop the turn of a failed continue step on the next check while the run is still active', async () => {
	const orgId = await seedBillingOrg({ balance: 1_000_000 })
	await env.DB.batch([
		env.DB.prepare('insert into user (id, name, email) values (?, ?, ?)').bind(
			USER,
			USER,
			`${USER}@hare.test`,
		),
		env.DB.prepare(
			'insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)',
		).bind(crypto.randomUUID(), orgId, USER, 'member', Date.now()),
	])
	const prompt = `${SLOW_WORD} ${crypto.randomUUID()}`
	const agentId = await seedAgent(
		definition({
			workflows: [
				{
					name: 'flow',
					steps: [
						{ id: 'long', type: 'agent', prompt, retries: 0, onError: 'continue' },
						{ id: 'gate', type: 'approval', message: 'Go on?' },
					],
				},
			],
		}),
		'active',
		orgId,
	)
	const owner = { orgId, agentId, userId: USER }
	const member = env.HareChat.get(env.HareChat.idFromName(connectInstanceName(agentId, USER)))
	const { runId } = viewOf(await rpc.startWorkflowRun({ ...owner, workflow: 'flow' }))
	await vi.waitFor(
		async () =>
			expect(
				await (
					member as unknown as { streamPromptsForTest(): Promise<string[]> }
				).streamPromptsForTest(),
			).toContain(prompt),
		{ timeout: 10_000 },
	)

	// The first stop is lost on its way to the turn's own instance.
	let stops = 0
	const restore = await runInDurableObject(member, (agent) => {
		let proto = Object.getPrototypeOf(agent) as Record<string, unknown>
		while (!Object.hasOwn(proto, 'stopIsolatedRun'))
			proto = Object.getPrototypeOf(proto) as Record<string, unknown>
		const original = proto.stopIsolatedRun as (this: unknown) => Promise<number>
		proto.stopIsolatedRun = async function () {
			if (stops++ === 0) throw new Error('connection lost')
			return original.call(this)
		}
		return () => {
			proto.stopIsolatedRun = original
		}
	})
	try {
		// What the Workflow reports when the step times out with its turn still going.
		await member.failWorkflowStep({ runId, stepId: 'long', error: 'Timed out.', fatal: false })
		expect(stops).toBe(1)
		await member.checkWorkflowRun(runId)
	} finally {
		restore()
	}
	const run = viewOf(await rpc.getWorkflowRun({ ...owner, runId }))
	expect(run.endedAt).toBeNull()
	expect(run.steps.map((s) => s.status)).toEqual(['failed', 'waiting'])
	expect(stops).toBe(2)
	// Longer than the stub's slow reply takes, so a turn left running would have been charged by now.
	await new Promise((resolve) => setTimeout(resolve, 2_500))
	expect((await ledgerOf(orgId)).charges).toHaveLength(0)
	await rpc.cancelWorkflowRun({ ...owner, runId })
})
