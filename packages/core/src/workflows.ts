// Workflow runs: start one of an agent's saved workflows, follow it, cancel it and answer its approvals.
// Run state lives in the calling member's own agent instance, reached through `ctx.workflows`, so the
// member always comes from the principal and never from input.
import { evaluateSpendGate, loadAgentTurn } from '@hare/data'
import {
	byokProviderOf,
	DecideWorkflowApprovalRpc,
	parseDefinition,
	StartWorkflowRunRpc,
	WorkflowRunId,
	WorkflowRunSummary,
	WorkflowRunView,
} from '@hare/definition'
import { effectiveEventCeilingUsd, estimateToMicroUsd } from '@hare/kit'
import { z } from 'zod'
import { byokProvidersForOrg } from './byok-models'
import { defineOperation, type OperationContext, OperationError } from './operation'
import { REFUSAL_STATUS } from './runs'
import { AgentIdInput } from './schemas'

export const StartWorkflowRunBody = StartWorkflowRunRpc.pick({
	workflow: true,
	input: true,
	idempotencyKey: true,
})
export const StartWorkflowRunInput = StartWorkflowRunBody.extend(AgentIdInput.shape)

export const ListWorkflowRunsQuery = z.object({
	limit: z.coerce.number().int().min(1).max(100).default(20),
})
export const ListWorkflowRunsInput = ListWorkflowRunsQuery.extend(AgentIdInput.shape)
export const WorkflowRunsOutput = z.object({ runs: z.array(WorkflowRunSummary) })

export const WorkflowRunInput = AgentIdInput.extend({ runId: WorkflowRunId })

export const DecideWorkflowApprovalBody = DecideWorkflowApprovalRpc.pick({
	approved: true,
	reason: true,
})
export const DecideWorkflowApprovalInput = DecideWorkflowApprovalBody.extend({
	...WorkflowRunInput.shape,
	stepId: DecideWorkflowApprovalRpc.shape.stepId,
})

async function loadOrgAgent(ctx: OperationContext, agentId: string) {
	if (!ctx.org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	const agent = await loadAgentTurn(ctx.db, agentId)
	if (!agent || agent.organizationId !== ctx.org.id) {
		throw new OperationError('NOT_FOUND', 'Agent not found.')
	}
	const owner = { orgId: ctx.org.id, agentId: agent.agentId, userId: ctx.principal.user.id }
	return { agent, owner }
}

function workflowRunner(ctx: OperationContext) {
	if (!ctx.workflows) {
		throw new OperationError('BAD_REQUEST', 'Workflow runner is not configured.')
	}
	return ctx.workflows
}

export const startWorkflowRunOp = defineOperation({
	name: 'startWorkflowRun',
	summary: "Start one of an agent's workflows and return the new run without waiting for it",
	permission: { kind: 'org' },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/workflow-runs' },
	input: StartWorkflowRunInput,
	output: WorkflowRunView,
	run: async (ctx, input) => {
		const { agent, owner } = await loadOrgAgent(ctx, input.agentId)
		if (agent.status === 'suspended') {
			throw new OperationError('FORBIDDEN', 'This agent is suspended.')
		}
		if (!agent.versionId || agent.versionNumber === null) {
			throw new OperationError('BAD_REQUEST', 'This agent has no saved version.')
		}
		const def = parseDefinition(agent.definition)
		if (!def.workflows.some((workflow) => workflow.name === input.workflow)) {
			throw new OperationError('NOT_FOUND', `This agent has no workflow named "${input.workflow}".`)
		}

		// A model on the org's own provider key or gateway is not billed, so the run is not gated on spend.
		const provider = byokProviderOf(def.model.id)
		const unbilled =
			provider !== null &&
			(await byokProvidersForOrg(ctx.db, owner.orgId)).activeProviders.has(provider)
		const decision = await evaluateSpendGate(ctx.db, {
			unbilled,
			orgId: owner.orgId,
			agentId: owner.agentId,
			agentCapMicroUsd: estimateToMicroUsd(def.limits.dailyCapUsd),
			capMode: def.limits.capMode,
			eventCeilingMicroUsd: estimateToMicroUsd(effectiveEventCeilingUsd(def.limits)),
			origin: 'api',
			mode: ctx.mode,
			...(ctx.now ? { now: ctx.now() } : {}),
		})
		// As in runAgent: a keyed start may be a retry, which must find its run even once the balance is spent.
		// Every step is gated again before it spends.
		if (decision.action === 'refuse' && !input.idempotencyKey) {
			throw new OperationError(REFUSAL_STATUS[decision.refusal.code], decision.refusal.message)
		}

		return workflowRunner(ctx).start({
			...owner,
			workflow: input.workflow,
			input: input.input,
			...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
		})
	},
})

export const listWorkflowRunsOp = defineOperation({
	name: 'listWorkflowRuns',
	summary: "List the signed-in member's recent workflow runs on an agent",
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/workflow-runs' },
	input: ListWorkflowRunsInput,
	output: WorkflowRunsOutput,
	run: async (ctx, input) => {
		const { owner } = await loadOrgAgent(ctx, input.agentId)
		return { runs: await workflowRunner(ctx).list({ ...owner, limit: input.limit }) }
	},
})

export const getWorkflowRunOp = defineOperation({
	name: 'getWorkflowRun',
	summary: "Get one of the signed-in member's workflow runs with every step",
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/workflow-runs/:runId' },
	input: WorkflowRunInput,
	output: WorkflowRunView,
	run: async (ctx, input) => {
		const { owner } = await loadOrgAgent(ctx, input.agentId)
		return workflowRunner(ctx).get({ ...owner, runId: input.runId })
	},
})

export const cancelWorkflowRunOp = defineOperation({
	name: 'cancelWorkflowRun',
	summary: "Cancel one of the signed-in member's workflow runs",
	permission: { kind: 'org' },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/workflow-runs/:runId/cancel' },
	input: WorkflowRunInput,
	output: WorkflowRunView,
	run: async (ctx, input) => {
		const { owner } = await loadOrgAgent(ctx, input.agentId)
		return workflowRunner(ctx).cancel({ ...owner, runId: input.runId })
	},
})

export const decideWorkflowApprovalOp = defineOperation({
	name: 'decideWorkflowApproval',
	summary: 'Approve or reject a workflow step that is waiting for the signed-in member',
	permission: { kind: 'org' },
	mutates: true,
	http: {
		method: 'POST',
		path: '/orgs/:orgId/agents/:agentId/workflow-runs/:runId/approvals/:stepId',
	},
	input: DecideWorkflowApprovalInput,
	output: WorkflowRunView,
	run: async (ctx, input) => {
		const { owner } = await loadOrgAgent(ctx, input.agentId)
		return workflowRunner(ctx).decideApproval({
			...owner,
			runId: input.runId,
			stepId: input.stepId,
			approved: input.approved,
			...(input.reason === undefined ? {} : { reason: input.reason }),
		})
	},
})
