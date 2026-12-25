// Workers RPC handlers for `HareAgents`' workflow methods (unreachable over HTTP). Each checks that the agent is
// the caller's organization's, then asks the member's own instance, so no one reaches another member's run.
import { createDb, loadAgentTurn } from '@hare/data'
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

/** Validates the input and loads its agent, or says why not. */
async function admit<S extends z.ZodType<RunOwner>>(options: {
	schema: S
	raw: z.input<S>
	env: Env
}) {
	const { schema, raw, env } = options
	const parsed = schema.safeParse(raw)
	if (!parsed.success) {
		const message = parsed.error.issues.map((i) => i.message).join('; ')
		return refuse('BAD_REQUEST', message || 'Invalid workflow request.')
	}
	const input = parsed.data
	const { orgId, agentId, userId } = input
	const agent = await loadAgentTurn(createDb(env.DB), agentId)
	if (!agent || agent.organizationId !== orgId) return refuse('NOT_FOUND', 'Agent not found.')
	const id = env.HareChat.idFromName(connectInstanceName(agentId, userId))
	return { ok: true, input, agent, member: env.HareChat.get(id) } as const
}

export function workflowRpc(env: Env): WorkflowRpc {
	return {
		async startWorkflowRun(raw) {
			const admitted = await admit({ schema: StartWorkflowRunRpc, raw, env })
			if (!admitted.ok) return admitted
			const { input, agent, member } = admitted
			if (agent.status === 'suspended') return refuse('FORBIDDEN', 'This agent is suspended.')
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
			const admitted = await admit({ schema: WorkflowRunRpc, raw, env })
			return admitted.ok ? admitted.member.getWorkflowRun(admitted.input.runId) : admitted
		},
		async listWorkflowRuns(raw) {
			const admitted = await admit({ schema: ListWorkflowRunsRpc, raw, env })
			return admitted.ok ? admitted.member.listWorkflowRuns(admitted.input.limit) : admitted
		},
		async cancelWorkflowRun(raw) {
			const admitted = await admit({ schema: WorkflowRunRpc, raw, env })
			return admitted.ok ? admitted.member.cancelWorkflowRun(admitted.input.runId) : admitted
		},
		async decideWorkflowApproval(raw) {
			const admitted = await admit({ schema: DecideWorkflowApprovalRpc, raw, env })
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
