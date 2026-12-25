// Internal Workers RPC handlers for durable agent workflows (unreachable over HTTP). Like `runAgent`, they
// trust the caller to have authenticated `userId`; every run is visible only to the member who started it.
import {
	claimWorkflowApproval,
	createDb,
	type Db,
	getWorkflowRun,
	insertWorkflowRun,
	isActiveWorkflowStatus,
	memberRoleForOrg,
	updateActiveWorkflowRun,
	type WorkflowRunRow,
	type WorkflowRunStatus,
} from '@hare/data'
import { z } from 'zod'
import { findRunnableAgent, type RunAgentRpcErrorStatus, stableRunKey } from './runs'
import {
	approvalEventType,
	type WorkflowStepDefinition,
	type WorkflowStepResult,
	workflowSteps,
} from './workflow-steps'

/** How long a finished run stays readable. */
export const WORKFLOW_RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const owner = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
})
const StartBody = owner.extend({
	steps: workflowSteps,
	/** A repeat with the same steps returns the first run and starts nothing. */
	idempotencyKey: z.string().min(1).max(128).optional(),
})
const RunBody = owner.extend({ runId: z.string().min(1).max(64) })
const ApprovalBody = RunBody.extend({ stepId: z.string().min(1), approved: z.boolean() })

export type StartWorkflowRpcInput = z.input<typeof StartBody>
export type WorkflowRunRpcInput = z.input<typeof RunBody>
export type AnswerWorkflowApprovalRpcInput = z.input<typeof ApprovalBody>

export type WorkflowRunView = {
	runId: string
	agentId: string
	status: WorkflowRunStatus
	/** The step it is on, or stopped at; null before the first step and once completed. */
	currentStepId: string | null
	/** The answer given to the approval it is on, until the engine acts on it. */
	approvalAnswer: boolean | null
	steps: WorkflowStepDefinition[]
	results: WorkflowStepResult[]
	error: string | null
	createdAt: number
	updatedAt: number
}

type Failure = { ok: false; status: RunAgentRpcErrorStatus | 'UNAVAILABLE'; message: string }
export type WorkflowRpcResponse = { ok: true; result: WorkflowRunView } | Failure

const fail = (status: Failure['status'], message: string): Failure => ({
	ok: false,
	status,
	message,
})
const invalid = (error: z.ZodError) =>
	fail('BAD_REQUEST', error.issues.map((i) => i.message).join('; '))
const NOT_FOUND = fail('NOT_FOUND', 'Workflow run not found.')
const UNBOUND = fail('UNAVAILABLE', 'Workflows are not configured on this deployment.')

function view(row: WorkflowRunRow): WorkflowRpcResponse {
	return {
		ok: true,
		result: {
			runId: row.id,
			agentId: row.agentId,
			status: row.status,
			currentStepId: row.currentStepId,
			approvalAnswer: row.approvalAnswer,
			// Written only by this app, from validated values.
			steps: row.steps as WorkflowStepDefinition[],
			results: row.results as WorkflowStepResult[],
			error: row.error,
			createdAt: row.createdAt.getTime(),
			updatedAt: row.updatedAt.getTime(),
		},
	}
}

async function viewById(db: Db, runId: string): Promise<WorkflowRpcResponse> {
	const row = await getWorkflowRun(db, runId)
	return row ? view(row) : NOT_FOUND
}

/** The run, if this member started it on this agent and is still in the organization. */
async function findOwnRun(db: Db, input: z.output<typeof RunBody>): Promise<WorkflowRunRow | null> {
	const [row, role] = await Promise.all([
		getWorkflowRun(db, input.runId),
		memberRoleForOrg(db, { organizationId: input.orgId, userId: input.userId }),
	])
	const owned =
		row?.organizationId === input.orgId &&
		row.agentId === input.agentId &&
		row.userId === input.userId
	return owned && role ? row : null
}

/** Creates the instance, or accepts the one an earlier or concurrent request with this id created. */
async function ensureInstance(workflow: Workflow, id: string): Promise<void> {
	try {
		await workflow.create({ id })
	} catch (error) {
		await workflow.get(id).catch(() => {
			throw error
		})
	}
}

export async function startWorkflow(
	raw: StartWorkflowRpcInput,
	env: Env,
): Promise<WorkflowRpcResponse> {
	const parsed = StartBody.safeParse(raw)
	if (!parsed.success) return invalid(parsed.error)
	if (!env.AGENT_WORKFLOW) return UNBOUND
	const { orgId, agentId, userId, steps, idempotencyKey } = parsed.data

	const db = createDb(env.DB)
	const role = await memberRoleForOrg(db, { organizationId: orgId, userId })
	if (!role) return fail('FORBIDDEN', 'Not a member of this organization.')
	const agent = await findRunnableAgent(db, { orgId, agentId })
	if (!agent.ok) return agent

	const id = await stableRunKey(
		idempotencyKey && JSON.stringify([orgId, agentId, userId, idempotencyKey]),
	)
	const isNew = await insertWorkflowRun(db, { id, organizationId: orgId, agentId, userId, steps })
	const row = await getWorkflowRun(db, id)
	if (!row) return NOT_FOUND
	if (!isNew && JSON.stringify(row.steps) !== JSON.stringify(steps)) {
		return fail('CONFLICT', 'This idempotency key was already used with different steps.')
	}
	// Also for a repeat: the first request may have stopped between recording the run and creating it.
	if (row.status === 'queued') {
		try {
			await ensureInstance(env.AGENT_WORKFLOW, id)
		} catch (error) {
			console.error(`Creating workflow ${id} failed`, error)
			// With a key, a repeat creates the instance. Without one nobody can, so the run is over.
			if (!idempotencyKey) {
				await updateActiveWorkflowRun(db, {
					id,
					set: { status: 'failed', error: 'The workflow could not be started.' },
				})
			}
			return fail('UNAVAILABLE', 'Could not start the workflow; retry shortly.')
		}
	}
	return view(row)
}

export async function getWorkflow(
	raw: WorkflowRunRpcInput,
	env: Env,
): Promise<WorkflowRpcResponse> {
	const parsed = RunBody.safeParse(raw)
	if (!parsed.success) return invalid(parsed.error)
	const db = createDb(env.DB)
	const row = await findOwnRun(db, parsed.data)
	if (!row) return NOT_FOUND
	if (!env.AGENT_WORKFLOW || !isActiveWorkflowStatus(row.status)) return view(row)

	// An instance stopped from outside, such as in the Cloudflare dashboard, never records its own end.
	const instance = await env.AGENT_WORKFLOW.get(row.id)
		.then((i) => i.status())
		.catch((error: unknown) => {
			console.warn(`Could not read the instance of workflow ${row.id}`, error)
		})
	if (instance?.status !== 'errored' && instance?.status !== 'terminated') return view(row)
	await updateActiveWorkflowRun(db, {
		id: row.id,
		set:
			instance.status === 'terminated'
				? { status: 'terminated' }
				: { status: 'failed', error: instance.error?.message ?? 'The workflow failed.' },
	})
	return viewById(db, row.id)
}

export async function answerWorkflowApproval(
	raw: AnswerWorkflowApprovalRpcInput,
	env: Env,
): Promise<WorkflowRpcResponse> {
	const parsed = ApprovalBody.safeParse(raw)
	if (!parsed.success) return invalid(parsed.error)
	if (!env.AGENT_WORKFLOW) return UNBOUND
	const { stepId, approved } = parsed.data
	const db = createDb(env.DB)
	const row = await findOwnRun(db, parsed.data)
	if (!row) return NOT_FOUND
	if (!(await claimWorkflowApproval(db, { id: row.id, stepId, approved }))) {
		return fail('CONFLICT', `This run is not waiting for that answer to approval "${stepId}".`)
	}
	// The answer is recorded, so a repeat can only send it again; the engine takes the first and ignores the rest.
	try {
		const instance = await env.AGENT_WORKFLOW.get(row.id)
		await instance.sendEvent({ type: approvalEventType(stepId), payload: { approved } })
	} catch (error) {
		console.error(`Answering approval ${stepId} of workflow ${row.id} failed`, error)
		return fail('UNAVAILABLE', 'Could not deliver the answer; retry shortly.')
	}
	return viewById(db, row.id)
}

/** Stops a run. A turn already under way finishes, and is charged, but no later step starts. */
export async function terminateWorkflow(
	raw: WorkflowRunRpcInput,
	env: Env,
): Promise<WorkflowRpcResponse> {
	const parsed = RunBody.safeParse(raw)
	if (!parsed.success) return invalid(parsed.error)
	const db = createDb(env.DB)
	const row = await findOwnRun(db, parsed.data)
	if (!row) return NOT_FOUND
	// Marking the row is what stops the run: the engine checks it before each step.
	if (await updateActiveWorkflowRun(db, { id: row.id, set: { status: 'terminated' } })) {
		await env.AGENT_WORKFLOW?.get(row.id)
			.then((instance) => instance.terminate())
			.catch((error: unknown) => {
				console.warn(`Could not terminate the instance of workflow ${row.id}`, error)
			})
	}
	return viewById(db, row.id)
}
