// Workers RPC handlers for `HareAgents`' workflow methods (unreachable over HTTP). Each checks that the agent is
// the caller's organization's, then asks the member's own instance, so no one reaches another member's run.
import { createDb, loadAgentAccess, loadAgentTurn } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import {
	DecideWorkflowApprovalRpc,
	ListWorkflowRunsRpc,
	parseDefinition,
	StartWorkflowRunRpc,
	type WorkflowRpc,
	type WorkflowRpcErrorStatus,
	WorkflowRunRpc,
} from '@hare/definition'
import type { z } from 'zod'
import type { RunOwner } from './store'

const refuse = (status: WorkflowRpcErrorStatus, message: string) =>
	({ ok: false, status, message }) as const

function parseInput<S extends z.ZodType<RunOwner>>(schema: S, raw: z.input<S>) {
	const parsed = schema.safeParse(raw)
	if (!parsed.success) {
		const message = parsed.error.issues.map((i) => i.message).join('; ')
		return refuse('BAD_REQUEST', message || 'Invalid workflow request.')
	}
	return { ok: true, input: parsed.data } as const
}

/** Validates input and verifies org ownership without loading `agent_versions.definition` or `org_billing`. */
async function admitAccess<S extends z.ZodType<RunOwner>>(options: {
	schema: S
	raw: z.input<S>
	env: Env
}) {
	const parsed = parseInput(options.schema, options.raw)
	if (!parsed.ok) return parsed
	const { orgId, agentId, userId } = parsed.input
	const agent = await loadAgentAccess(createDb(options.env.DB), {
		agentId,
		organizationId: orgId,
	})
	if (!agent) return refuse('NOT_FOUND', 'Agent not found.')
	const id = options.env.HareChat.idFromName(connectInstanceName(agentId, userId))
	return { ok: true, input: parsed.input, member: options.env.HareChat.get(id) } as const
}

/** Validates input and loads the full active definition for starting a workflow run. */
async function admitStart(raw: z.input<typeof StartWorkflowRunRpc>, env: Env) {
	const parsed = parseInput(StartWorkflowRunRpc, raw)
	if (!parsed.ok) return parsed
	const { orgId, agentId, userId } = parsed.input
	const agent = await loadAgentTurn(createDb(env.DB), agentId)
	if (!agent || agent.organizationId !== orgId) return refuse('NOT_FOUND', 'Agent not found.')
	const id = env.HareChat.idFromName(connectInstanceName(agentId, userId))
	return { ok: true, input: parsed.input, agent, member: env.HareChat.get(id) } as const
}

export function workflowRpc(env: Env): WorkflowRpc {
	return {
		async startWorkflowRun(raw) {
			const admitted = await admitStart(raw, env)
			if (!admitted.ok) return admitted
			const { input, agent, member } = admitted
			if (agent.blocked) return refuse('FORBIDDEN', agent.blocked.message)
			if (!agent.versionId || agent.versionNumber === null)
				return refuse('BAD_REQUEST', 'This agent has no saved version.')
			const definition = parseDefinition(agent.definition).workflows.find(
				(workflow) => workflow.name === input.workflow,
			)
			if (!definition) return refuse('NOT_FOUND', 'Workflow not found.')
			return member.startWorkflowRun({
				owner: { orgId: input.orgId, agentId: input.agentId, userId: input.userId },
				definition,
				trigger: 'api',
				input: input.input,
				...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
			})
		},
		async getWorkflowRun(raw) {
			const admitted = await admitAccess({ schema: WorkflowRunRpc, raw, env })
			return admitted.ok ? admitted.member.getWorkflowRun(admitted.input.runId) : admitted
		},
		async listWorkflowRuns(raw) {
			const admitted = await admitAccess({ schema: ListWorkflowRunsRpc, raw, env })
			return admitted.ok ? admitted.member.listWorkflowRuns(admitted.input.limit) : admitted
		},
		async cancelWorkflowRun(raw) {
			const admitted = await admitAccess({ schema: WorkflowRunRpc, raw, env })
			return admitted.ok ? admitted.member.cancelWorkflowRun(admitted.input.runId) : admitted
		},
		async decideWorkflowApproval(raw) {
			const admitted = await admitAccess({ schema: DecideWorkflowApprovalRpc, raw, env })
			if (!admitted.ok) return admitted
			const { runId, stepId, approved, reason } = admitted.input
			return admitted.member.decideWorkflowApproval({
				runId,
				stepId,
				approved,
				...(reason === undefined ? {} : { reason }),
			})
		},
	}
}
