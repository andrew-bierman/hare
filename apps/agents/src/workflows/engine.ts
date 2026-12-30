import type { AgentWorkflowDefinition, WorkflowStep } from '@hare/definition'
import { conditionHolds } from './condition'
import { renderTemplate } from './template'

export interface StepResult {
	text: string
	/** Structured output; null when the step has none. */
	output: unknown
	costMicroUsd: number
}

export type StepOutcome =
	| { status: 'completed'; result: StepResult }
	| { status: 'skipped' }
	/** Only agent steps with `onError: 'continue'` let the run go on after this. */
	| { status: 'failed'; error: string; costMicroUsd: number }

/** Throw this from executeStep to carry the cost already spent. */
export class WorkflowStepError extends Error {
	readonly costMicroUsd: number

	constructor(message: string, costMicroUsd = 0) {
		super(message)
		this.name = 'WorkflowStepError'
		this.costMicroUsd = costMicroUsd
	}
}

export interface RunDagOptions {
	workflow: AgentWorkflowDefinition
	input: string
	/** Runs one step whose templates are already rendered into `text` (the prompt or approval message; '' for sleep). */
	executeStep: (step: WorkflowStep, text: string) => Promise<StepResult>
	/** Awaited after a step is skipped or a `continue` step fails, before dependents start. */
	onSettled?: (step: WorkflowStep, outcome: StepOutcome) => Promise<void>
}

export type DagResult =
	| { status: 'completed'; outcomes: Record<string, StepOutcome> }
	| { status: 'failed'; stepId: string; error: string; outcomes: Record<string, StepOutcome> }

function failedOutcome(error: unknown): Extract<StepOutcome, { status: 'failed' }> {
	return {
		status: 'failed',
		error: error instanceof Error ? error.message : String(error),
		costMicroUsd: error instanceof WorkflowStepError ? error.costMicroUsd : 0,
	}
}

function templateOf(step: WorkflowStep): string {
	if (step.type === 'agent') return step.prompt
	return step.type === 'approval' ? step.message : ''
}

function findDuplicateId(steps: WorkflowStep[]): string | undefined {
	const seen = new Set<string>()
	for (const step of steps) {
		if (seen.has(step.id)) return step.id
		seen.add(step.id)
	}
	return undefined
}

/**
 * Runs a workflow's steps in dependency order, each as soon as its own needs settle. A Cloudflare Workflow replays
 * this from the start after an eviction, so it reads no clock or randomness and decides only from step outcomes.
 *
 * The first fatal failure starts nothing new and waits only for running agent steps, whose cost must be recorded.
 * Approvals and sleeps still waiting then are abandoned, since they could hold a failed run open for days: like
 * steps that never started, they are absent from `outcomes`, and however they settle later is ignored.
 */
export async function runDag(options: RunDagOptions): Promise<DagResult> {
	const { workflow, input, executeStep, onSettled } = options
	const { steps, maxConcurrency } = workflow

	const duplicate = findDuplicateId(steps)
	if (duplicate !== undefined)
		return {
			status: 'failed',
			stepId: duplicate,
			error: `More than one step has the id "${duplicate}"`,
			outcomes: {},
		}

	const outcomes = new Map<string, StepOutcome>()
	/** Results of completed steps, the only ones templates and conditions can read. */
	const completed = new Map<string, StepResult>()
	const started = new Set<string>()
	const inFlight = new Map<string, Promise<void>>()
	/** Running approvals and sleeps, which a failed run doesn't wait for. */
	const abandonable = new Set<string>()
	let executing = 0
	let failure: { stepId: string; error: string } | undefined

	// Build a reverse dependency index so settling a step unlocks only its direct dependents
	// (O(V + E) scheduling instead of rescanning every step on every completion), preserving
	// exact definition-order dispatch when concurrency slots open.
	const dependents = new Map<string, number[]>()
	const remainingNeeds = new Int32Array(steps.length)
	const readyIndices: number[] = []
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!
		if (step.needs.length === 0) {
			readyIndices.push(i)
			continue
		}
		const uniqueNeeds = step.needs.length === 1 ? step.needs : [...new Set(step.needs)]
		remainingNeeds[i] = uniqueNeeds.length
		for (const needId of uniqueNeeds) {
			const list = dependents.get(needId)
			if (list) list.push(i)
			else dependents.set(needId, [i])
		}
	}

	const insertReady = (idx: number) => {
		// Keep `readyIndices` in ascending definition order.
		let pos = readyIndices.length
		while (pos > 0 && readyIndices[pos - 1]! > idx) pos--
		readyIndices.splice(pos, 0, idx)
	}

	const recordOutcome = (stepId: string, outcome: StepOutcome) => {
		outcomes.set(stepId, outcome)
		const deps = dependents.get(stepId)
		if (!deps) return
		for (const depIdx of deps) {
			const left = (remainingNeeds[depIdx] ?? 0) - 1
			remainingNeeds[depIdx] = left
			if (left === 0) insertReady(depIdx)
		}
	}

	const shouldRun = (step: WorkflowStep) => {
		const joined =
			step.join === 'any' && step.needs.length > 0
				? step.needs.some((id) => completed.has(id))
				: step.needs.every((id) => completed.has(id))
		return joined && (!step.when || conditionHolds({ condition: step.when, steps: completed }))
	}

	const fail = (step: WorkflowStep, outcome: Extract<StepOutcome, { status: 'failed' }>) => {
		recordOutcome(step.id, outcome)
		failure ??= { stepId: step.id, error: outcome.error }
	}

	/** Reports an outcome the run survives; if reporting itself fails, so does the run. */
	const settle = async (step: WorkflowStep, outcome: StepOutcome) => {
		try {
			await onSettled?.(step, outcome)
			recordOutcome(step.id, outcome)
		} catch (error) {
			const costMicroUsd = outcome.status === 'failed' ? outcome.costMicroUsd : 0
			fail(step, { ...failedOutcome(error), costMicroUsd })
		}
	}

	const execute = async (step: WorkflowStep) => {
		const isAbandoned = () => failure !== undefined && step.type !== 'agent'
		if (step.type !== 'agent') abandonable.add(step.id)
		try {
			const text = renderTemplate({
				template: templateOf(step),
				scope: { input, steps: completed },
			})
			const result = await executeStep(step, text)
			if (isAbandoned()) return
			completed.set(step.id, result)
			recordOutcome(step.id, { status: 'completed', result })
		} catch (error) {
			if (isAbandoned()) return
			const outcome = failedOutcome(error)
			if (step.type === 'agent' && step.onError === 'continue') await settle(step, outcome)
			else fail(step, outcome)
		} finally {
			executing--
		}
	}

	const track = (step: WorkflowStep, work: Promise<void>) => {
		started.add(step.id)
		inFlight.set(
			step.id,
			work.finally(() => inFlight.delete(step.id)),
		)
	}

	while (!failure) {
		for (let i = 0; i < readyIndices.length && !failure;) {
			const step = steps[readyIndices[i]!]!
			if (!shouldRun(step)) {
				readyIndices.splice(i, 1)
				track(step, settle(step, { status: 'skipped' }))
			} else if (executing < maxConcurrency) {
				readyIndices.splice(i, 1)
				executing++
				track(step, execute(step))
			} else {
				i++
			}
		}
		if (inFlight.size === 0) break
		await Promise.race(inFlight.values())
	}
	await Promise.all([...inFlight].flatMap(([id, work]) => (abandonable.has(id) ? [] : [work])))

	const stuck = steps.find((step) => !started.has(step.id))
	if (!failure && stuck)
		failure = {
			stepId: stuck.id,
			error: `Step "${stuck.id}" can never start: its needs are missing or form a cycle`,
		}

	// Definition order, so the result doesn't depend on which concurrent step finished first.
	const ordered = Object.fromEntries(
		steps.flatMap((step) => {
			const outcome = outcomes.get(step.id)
			return outcome ? [[step.id, outcome] as const] : []
		}),
	)
	return failure
		? { status: 'failed', ...failure, outcomes: ordered }
		: { status: 'completed', outcomes: ordered }
}
