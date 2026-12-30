import { z } from 'zod'

/** Upper bounds that keep one run's fan-out, storage and spend small. */
export const WORKFLOW_LIMITS = {
	workflowsPerAgent: 10,
	steps: 20,
	concurrency: 5,
	inputChars: 16_000,
	/** Longest text kept from one step; anything past it is cut before it is stored or templated. */
	outputChars: 32_000,
	/** Longest prompt sent to an agent once templates are filled in (the run API's own limit). */
	promptChars: 32_000,
} as const

const WorkflowName = z
	.string()
	.regex(
		/^[a-z][a-z0-9-]{0,47}$/,
		'Start with a lowercase letter, then use up to 47 more letters, numbers or dashes',
	)
const WorkflowStepId = z
	.string()
	.regex(
		/^[a-z][a-z0-9_]{0,31}$/,
		'Start with a lowercase letter, then use up to 31 more letters, numbers or underscores',
	)

export const WORKFLOW_CONDITION_OPS = ['equals', 'not_equals', 'contains', 'exists'] as const

/** Runs the step only when an upstream step's result matches; otherwise the step is skipped. */
export const WorkflowCondition = z.strictObject({
	/** An upstream step (a direct or transitive need). */
	step: WorkflowStepId,
	/** Dot path into the step's structured output (`items.0.id`); omitted compares its text. */
	path: z.string().min(1).max(200).optional(),
	op: z.enum(WORKFLOW_CONDITION_OPS),
	/** Required by every op but `exists`. */
	value: z.union([z.string().max(1_000), z.number(), z.boolean(), z.null()]).optional(),
})
export type WorkflowCondition = z.output<typeof WorkflowCondition>

const stepBase = {
	id: WorkflowStepId,
	/** Steps that must settle first. Steps with no unmet needs run in parallel. */
	needs: z.array(WorkflowStepId).max(WORKFLOW_LIMITS.steps).default([]),
	/**
	 * `all` runs once every need completed and is skipped if any was skipped. `any` waits for every need to
	 * settle and runs if at least one completed, which joins conditional branches.
	 */
	join: z.enum(['all', 'any']).default('all'),
	when: WorkflowCondition.optional(),
}

const AgentStep = z.strictObject({
	...stepBase,
	type: z.literal('agent'),
	/** An agent in the same organization; omitted runs the agent that owns the workflow. */
	agentId: z.string().min(1).max(128).optional(),
	/** May hold `{{input}}`, `{{steps.<id>.text}}` and `{{steps.<id>.output.<path>}}`. */
	prompt: z.string().min(1).max(8_000),
	/** Extra attempts after a transient failure. Refusals (spend, suspension) are never retried. */
	retries: z.number().int().min(0).max(5).default(2),
	timeoutMinutes: z.number().int().min(1).max(30).default(10),
	/** `continue` records the failure and treats the step as skipped for the steps that need it. */
	onError: z.enum(['fail', 'continue']).default('fail'),
})

const ApprovalStep = z.strictObject({
	...stepBase,
	type: z.literal('approval'),
	/** Shown to the member; takes the same templates as a prompt. */
	message: z.string().min(1).max(2_000),
	/** An unanswered approval fails the run after this long. */
	timeoutHours: z.number().int().min(1).max(168).default(24),
})

const SleepStep = z.strictObject({
	...stepBase,
	type: z.literal('sleep'),
	minutes: z.number().int().min(1).max(10_080),
})

export const WorkflowStep = z.discriminatedUnion('type', [AgentStep, ApprovalStep, SleepStep])
export type WorkflowStep = z.output<typeof WorkflowStep>

export interface WorkflowProblem {
	path: (string | number)[]
	message: string
}

/** One `{{...}}` in a prompt or approval message. `text.slice(start, end)` is the whole placeholder. */
export type WorkflowTemplateRef = { start: number; end: number } & (
	| { kind: 'input' }
	| { kind: 'text'; stepId: string }
	/** `path` is null for the whole output. */
	| { kind: 'output'; stepId: string; path: string | null }
	| { kind: 'invalid' }
)

const STEP_REF =
	/^steps\.([a-z][a-z0-9_]{0,31})\.(?:(text)|output(?:\.([^\s{}.]+(?:\.[^\s{}.]+)*))?)$/

/**
 * Every `{{...}}` in a text, in order; a `{{` that is never closed is plain text. It scans with `indexOf`
 * because a regex that looks for the closing braces is quadratic on a long run of `{`.
 */
export function workflowTemplateRefs(text: string): WorkflowTemplateRef[] {
	const refs: WorkflowTemplateRef[] = []
	let start = text.indexOf('{{')
	while (start !== -1) {
		const close = text.indexOf('}}', start + 2)
		if (close === -1) break
		const end = close + 2
		const expression = text.slice(start + 2, close).trim()
		const step = STEP_REF.exec(expression)
		if (expression === 'input') refs.push({ kind: 'input', start, end })
		else if (step?.[2]) refs.push({ kind: 'text', stepId: step[1], start, end })
		else if (step) refs.push({ kind: 'output', stepId: step[1], path: step[3] ?? null, start, end })
		else refs.push({ kind: 'invalid', start, end })
		start = text.indexOf('{{', end)
	}
	return refs
}

/** The ids in `needs` and all they need in turn, directly or through other steps. */
export function upstreamSteps(
	needs: readonly string[],
	needsOf: ReadonlyMap<string, string[]>,
): Set<string> {
	const upstream = new Set<string>()
	const queue = [...needs]
	for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
		if (upstream.has(id)) continue
		upstream.add(id)
		queue.push(...(needsOf.get(id) ?? []))
	}
	return upstream
}

/** One problem per `needs` entry that closes a loop, found depth first. */
function cycleProblems(steps: WorkflowStep[], indexOf: Map<string, number>): WorkflowProblem[] {
	const problems: WorkflowProblem[] = []
	const done = new Set<number>()
	const trail: number[] = []
	const visit = (index: number) => {
		trail.push(index)
		for (const [position, need] of steps[index].needs.entries()) {
			const next = indexOf.get(need)
			if (next === undefined || next === index || done.has(next)) continue
			const loopStart = trail.indexOf(next)
			if (loopStart === -1) {
				visit(next)
				continue
			}
			const loop = [...trail.slice(loopStart), next].map((i) => steps[i].id)
			problems.push({
				path: ['steps', index, 'needs', position],
				message: `Steps need each other in a loop: ${loop.join(' → ')}`,
			})
		}
		trail.pop()
		done.add(index)
	}
	for (const index of indexOf.values()) if (!done.has(index)) visit(index)
	return problems
}

/** Graph problems a per-field schema can't express: duplicate ids, unknown needs, cycles, bad references. */
export function workflowProblems(workflow: { steps: WorkflowStep[] }): WorkflowProblem[] {
	const { steps } = workflow
	// Zod still runs refinements after a failed length check, which already reports the oversized array.
	if (
		steps.length > WORKFLOW_LIMITS.steps ||
		steps.some((step) => step.needs.length > WORKFLOW_LIMITS.steps)
	)
		return []

	const problems: WorkflowProblem[] = []
	const indexOf = new Map<string, number>()
	const needsOf = new Map<string, string[]>()
	for (const [index, step] of steps.entries()) {
		if (indexOf.has(step.id))
			problems.push({ path: ['steps', index, 'id'], message: `Duplicate step id "${step.id}"` })
		else {
			indexOf.set(step.id, index)
			needsOf.set(step.id, step.needs)
		}
	}

	for (const [index, step] of steps.entries()) {
		const seen = new Set<string>()
		for (const [position, need] of step.needs.entries()) {
			const path = ['steps', index, 'needs', position]
			if (seen.has(need)) problems.push({ path, message: `"${need}" is listed twice` })
			else if (need === step.id) problems.push({ path, message: 'A step cannot need itself' })
			else if (!indexOf.has(need)) problems.push({ path, message: `No step has the id "${need}"` })
			seen.add(need)
		}
	}
	problems.push(...cycleProblems(steps, indexOf))

	for (const [index, step] of steps.entries()) {
		const text = step.type === 'sleep' ? null : step.type === 'agent' ? step.prompt : step.message
		const hasTemplates = text !== null && text.includes('{{')
		if (!step.when && !hasTemplates) continue

		let upstream: Set<string> | undefined
		const referenceProblem = (id: string): string | null => {
			if (id === step.id) return 'A step cannot use its own result'
			if (!indexOf.has(id)) return `No step has the id "${id}"`
			upstream ??= upstreamSteps(needsOf.get(step.id) ?? [], needsOf)
			if (!upstream.has(id))
				return `"${id}" may not have run yet: add it to this step's needs, directly or through another step`
			return null
		}

		if (step.when) {
			const message = referenceProblem(step.when.step)
			if (message) problems.push({ path: ['steps', index, 'when', 'step'], message })
			if (step.when.op !== 'exists' && step.when.value === undefined)
				problems.push({
					path: ['steps', index, 'when', 'value'],
					message: `"${step.when.op}" needs a value to compare with`,
				})
		}

		if (!hasTemplates || text === null) continue
		const field = step.type === 'agent' ? 'prompt' : 'message'
		// The first bad reference per text is enough, and bounds the issues a hostile text can produce.
		for (const ref of workflowTemplateRefs(text)) {
			let message: string | null = null
			if (ref.kind === 'invalid')
				message = `Unknown template ${text.slice(ref.start, Math.min(ref.end, ref.start + 80))}: use {{input}}, {{steps.<id>.text}} or {{steps.<id>.output.<path>}}`
			else if (ref.kind !== 'input') message = referenceProblem(ref.stepId)
			if (!message) continue
			problems.push({ path: ['steps', index, field], message })
			break
		}
	}
	return problems
}

export const AgentWorkflowDefinition = z
	.strictObject({
		name: WorkflowName,
		description: z.string().max(500).default(''),
		/** How many steps may run at once. */
		maxConcurrency: z.number().int().min(1).max(WORKFLOW_LIMITS.concurrency).default(3),
		/** What starts a run besides a member; scheduled tasks name their workflow themselves. */
		triggers: z
			.strictObject({
				/** The agent's inbound webhook starts this workflow, with the event as input, instead of a chat turn. */
				webhook: z.boolean().default(false),
			})
			.prefault({}),
		steps: z.array(WorkflowStep).min(1).max(WORKFLOW_LIMITS.steps),
	})
	.superRefine((workflow, ctx) => {
		for (const problem of workflowProblems(workflow))
			ctx.addIssue({ code: 'custom', path: problem.path, message: problem.message })
	})
export type AgentWorkflowDefinition = z.output<typeof AgentWorkflowDefinition>

// Run state, shared by hare-agents (which stores it) and @hare/core (which serves it).

/** What started a run. Everything but `api` is spend-gated as an event. */
export const WORKFLOW_RUN_TRIGGERS = ['api', 'schedule', 'webhook'] as const
export type WorkflowRunTrigger = (typeof WORKFLOW_RUN_TRIGGERS)[number]

export const WORKFLOW_RUN_STATUSES = [
	'queued',
	'running',
	'waiting',
	'completed',
	'failed',
	'cancelled',
] as const
export const WORKFLOW_STEP_STATUSES = [
	'pending',
	'running',
	/** An approval waiting for the member, or a sleep. */
	'waiting',
	'completed',
	'skipped',
	'failed',
	'cancelled',
] as const
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number]
export type WorkflowStepStatus = (typeof WORKFLOW_STEP_STATUSES)[number]

/** Whether a run can still change. */
export const isRunActive = (status: WorkflowRunStatus) =>
	status === 'queued' || status === 'running' || status === 'waiting'

export const WorkflowStepRunView = z.object({
	id: z.string(),
	type: z.enum(['agent', 'approval', 'sleep']),
	status: z.enum(WORKFLOW_STEP_STATUSES),
	/** The agent's reply, or the approval message while one is waiting. */
	text: z.string().nullable(),
	/** Structured output, when the step's agent has a response schema. */
	output: z.unknown().nullable(),
	error: z.string().nullable(),
	costMicroUsd: z.number().int().nonnegative(),
	startedAt: z.number().int().nullable(),
	endedAt: z.number().int().nullable(),
})
export type WorkflowStepRunView = z.output<typeof WorkflowStepRunView>

export const WorkflowRunSummary = z.object({
	runId: z.string(),
	agentId: z.string(),
	workflow: z.string(),
	trigger: z.enum(WORKFLOW_RUN_TRIGGERS),
	status: z.enum(WORKFLOW_RUN_STATUSES),
	error: z.string().nullable(),
	costMicroUsd: z.number().int().nonnegative(),
	createdAt: z.number().int(),
	endedAt: z.number().int().nullable(),
})
export type WorkflowRunSummary = z.output<typeof WorkflowRunSummary>

/** One run with every step, in definition order. */
export const WorkflowRunView = WorkflowRunSummary.extend({
	input: z.string(),
	steps: z.array(WorkflowStepRunView),
})
export type WorkflowRunView = z.output<typeof WorkflowRunView>

// Workers RPC between hare-web and hare-agents. A run belongs to the member who started it: it lives in that
// member's own `{agentId}.{userId}` instance, so another member's run id is simply not found.

const runOwner = {
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
}
export const WorkflowRunId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/)

export const StartWorkflowRunRpc = z.object({
	...runOwner,
	workflow: WorkflowName,
	input: z.string().max(WORKFLOW_LIMITS.inputChars).default(''),
	/** The same key returns the run it first started; the same key with other input is a conflict. */
	idempotencyKey: z.string().min(1).max(128).optional(),
})
export const WorkflowRunRpc = z.object({ ...runOwner, runId: WorkflowRunId })
export const ListWorkflowRunsRpc = z.object({
	...runOwner,
	limit: z.number().int().min(1).max(100).default(20),
})
export const DecideWorkflowApprovalRpc = WorkflowRunRpc.extend({
	stepId: WorkflowStepId,
	approved: z.boolean(),
	reason: z.string().max(1_000).optional(),
})
export type StartWorkflowRunRpcInput = z.input<typeof StartWorkflowRunRpc>
export type WorkflowRunRpcInput = z.input<typeof WorkflowRunRpc>
export type ListWorkflowRunsRpcInput = z.input<typeof ListWorkflowRunsRpc>
export type DecideWorkflowApprovalRpcInput = z.input<typeof DecideWorkflowApprovalRpc>

export type WorkflowRpcErrorStatus =
	'BAD_REQUEST' | 'PAYMENT_REQUIRED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'TOO_MANY_REQUESTS'

/** `resultJson` is a serialized `T`: structured output is `unknown`, which Workers RPC types can't carry. */
export type WorkflowRpcResponse<_T> =
	{ ok: true; resultJson: string } | { ok: false; status: WorkflowRpcErrorStatus; message: string }

/** The methods hare-agents' entrypoint adds, called by hare-web through `HARE_AGENTS`. */
export interface WorkflowRpc {
	startWorkflowRun(input: StartWorkflowRunRpcInput): Promise<WorkflowRpcResponse<WorkflowRunView>>
	getWorkflowRun(input: WorkflowRunRpcInput): Promise<WorkflowRpcResponse<WorkflowRunView>>
	listWorkflowRuns(
		input: ListWorkflowRunsRpcInput,
	): Promise<WorkflowRpcResponse<WorkflowRunSummary[]>>
	cancelWorkflowRun(input: WorkflowRunRpcInput): Promise<WorkflowRpcResponse<WorkflowRunView>>
	decideWorkflowApproval(
		input: DecideWorkflowApprovalRpcInput,
	): Promise<WorkflowRpcResponse<WorkflowRunView>>
}
