// Queries and requests for a member's workflow runs, and what a run's state means on screen.
import type { WorkflowRunStatus, WorkflowStepRunView, WorkflowStepStatus } from '@hare/definition'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

/** How often an open page asks again while a run it shows can still change. */
const POLL_MS = 2_000

export interface AgentRef {
	orgId: string
	agentId: string
}

// Wrapped, because the client answers any property: returned bare from here, `await` would call its `then`.
const runsApi = async (ref: AgentRef) => ({
	runs: (await apiClient()).v1.orgs({ orgId: ref.orgId }).agents({ agentId: ref.agentId })[
		'workflow-runs'
	],
})

export const isRunActive = (status: WorkflowRunStatus) =>
	status === 'queued' || status === 'running' || status === 'waiting'

export const workflowRunsKey = (ref: AgentRef) =>
	['agents', ref.orgId, ref.agentId, 'workflow-runs'] as const

export const workflowRunsQuery = (ref: AgentRef) =>
	queryOptions({
		queryKey: [...workflowRunsKey(ref), 'list'] as const,
		queryFn: async () => unwrap(await (await runsApi(ref)).runs.get({ query: { limit: 20 } })),
		refetchInterval: ({ state }) =>
			state.data?.runs.some((run) => isRunActive(run.status)) ? POLL_MS : false,
	})

export const workflowRunQuery = (options: AgentRef & { runId: string }) =>
	queryOptions({
		queryKey: [...workflowRunsKey(options), options.runId] as const,
		queryFn: async () =>
			unwrap(await (await runsApi(options)).runs({ runId: options.runId }).get()),
		refetchInterval: ({ state }) =>
			state.data && isRunActive(state.data.status) ? POLL_MS : false,
		// A run that is not there will not appear by asking again.
		retry: false,
	})

export async function startWorkflowRun(
	options: AgentRef & { workflow: string; input: string; idempotencyKey: string },
) {
	const { workflow, input, idempotencyKey } = options
	return unwrap(await (await runsApi(options)).runs.post({ workflow, input, idempotencyKey }))
}

export async function cancelWorkflowRun(options: AgentRef & { runId: string }) {
	return unwrap(await (await runsApi(options)).runs({ runId: options.runId }).cancel.post())
}

export async function answerApproval(
	options: AgentRef & { runId: string; stepId: string; approved: boolean; reason: string },
) {
	const { runId, stepId, approved } = options
	const reason = options.reason.trim()
	const { runs } = await runsApi(options)
	return unwrap(
		await runs({ runId })
			.approvals({ stepId })
			.post({ approved, ...(reason && { reason }) }),
	)
}

export const RUN_STATUS_LABEL: Record<WorkflowRunStatus, string> = {
	queued: 'Starting',
	running: 'Running',
	waiting: 'Waiting',
	completed: 'Completed',
	failed: 'Failed',
	cancelled: 'Cancelled',
}

export const TRIGGER_LABEL = {
	api: 'Started by you',
	schedule: 'Started by a schedule',
	webhook: 'Started by the webhook',
} as const

const STEP_STATUS_LABEL: Record<WorkflowStepStatus, string> = {
	pending: 'Not started',
	running: 'Running',
	waiting: 'Waiting',
	completed: 'Completed',
	skipped: 'Skipped',
	failed: 'Failed',
	cancelled: 'Cancelled',
}

export function stepStatusLabel(step: Pick<WorkflowStepRunView, 'type' | 'status'>): string {
	if (step.type === 'approval' && step.status === 'waiting') return 'Waiting for you'
	if (step.type === 'approval' && step.status === 'completed') return 'Approved'
	return STEP_STATUS_LABEL[step.status]
}

/** The approvals waiting for an answer. */
export const waitingApprovals = (steps: readonly WorkflowStepRunView[]) =>
	steps.filter((step) => step.type === 'approval' && step.status === 'waiting')
