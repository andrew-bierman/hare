// The Cloudflare Workflow behind one run: walks the graph with durable steps. It keeps no state of its own; every
// report to the member's agent happens inside a named step, so a replay repeats none that already landed.
import { createDb, memberRoleForOrg } from '@hare/data'
import { WORKFLOW_LIMITS, type WorkflowStep } from '@hare/definition'
import { AgentWorkflow, type AgentWorkflowEvent, type AgentWorkflowStep } from 'agents/workflows'
import type { DefaultProgress } from 'agents/workflows'
import type { HareChat } from '../hare-chat'
import { executeAgentRun } from '../runs'
import { runDag, type StepResult, WorkflowStepError } from './engine'
import {
	approvalEventType,
	type BeginStepResult,
	type HareWorkflowParams,
	type StepValue,
} from './member-runs'
import { safeError, stepTurnKey } from './step-turns'
import { truncateText } from './template'

/** Larger structured output fails the step: cut JSON would mislead the steps that read it. */
const MAX_OUTPUT_BYTES = 128 * 1024
const textEncoder = new TextEncoder()

/** Reports outlast a deploy, during which the agent may still run the old code for five minutes. */
const REPORT = {
	retries: { limit: 8, delay: '2 seconds', backoff: 'exponential' },
	timeout: '2 minutes',
} as const

type StepOf<T extends WorkflowStep['type']> = Extract<WorkflowStep, { type: T }>

export class HareWorkflow extends AgentWorkflow<
	HareChat,
	HareWorkflowParams,
	DefaultProgress,
	Env
> {
	async run(event: AgentWorkflowEvent<HareWorkflowParams>, step: AgentWorkflowStep) {
		const { runId, definition, input } = event.payload
		const reported = new Set<string>()
		const fail = (options: { stepId: string; error: string; fatal: boolean }) => {
			reported.add(options.stepId)
			return step.do(`${options.stepId}:fail`, REPORT, () =>
				this.agent.failWorkflowStep({ runId, ...options }),
			)
		}
		const result = await runDag({
			workflow: definition,
			input,
			executeStep: async (node, text) => {
				const value = await this.#execute({ params: event.payload, step, node, text })
				if (value.ok) return resultOf(value)
				const fatal = node.type !== 'agent' || node.onError === 'fail'
				const costMicroUsd = await fail({ stepId: node.id, error: value.error, fatal })
				throw new WorkflowStepError(value.error, costMicroUsd)
			},
			onSettled: async (node, outcome) => {
				const stepId = node.id
				if (outcome.status === 'skipped')
					await step.do(`${stepId}:skip`, REPORT, async () => {
						await this.agent.skipWorkflowStep({ runId, stepId })
					})
				else if (outcome.status === 'failed' && !reported.has(stepId))
					await fail({ stepId, error: safeError(outcome.error, this.env), fatal: false })
			},
		})
		if (result.status === 'completed')
			await step.do('run:complete', REPORT, async () => {
				await this.agent.completeWorkflowRun(runId)
			})
		// A step that failed before it could run, on a template that does not resolve for example.
		else if (!reported.has(result.stepId))
			await fail({
				stepId: result.stepId,
				error: safeError(result.error, this.env),
				fatal: true,
			})
	}

	#execute(options: {
		params: HareWorkflowParams
		step: AgentWorkflowStep
		node: WorkflowStep
		text: string
	}): Promise<StepValue> {
		const { params, step, node, text } = options
		if (node.type === 'agent') return this.#agentStep({ params, step, node, prompt: text })
		if (node.type === 'approval')
			return this.#approvalStep({ runId: params.runId, step, node, message: text })
		return this.#sleepStep({ runId: params.runId, step, node })
	}

	#begin(options: Parameters<HareChat['beginWorkflowStep']>[0]) {
		return plain<BeginStepResult>(this.agent.beginWorkflowStep(options))
	}

	async #agentStep(options: {
		params: HareWorkflowParams
		step: AgentWorkflowStep
		node: StepOf<'agent'>
		prompt: string
	}): Promise<StepValue> {
		const { params, step, node, prompt } = options
		let value: StepValue
		try {
			value = await step.do(
				node.id,
				{
					retries: { limit: node.retries, delay: '5 seconds', backoff: 'exponential' },
					timeout: `${node.timeoutMinutes} minutes`,
				},
				() => this.#runTurn({ params, node, prompt }),
			)
		} catch (error) {
			const message = safeError(error, this.env)
			return {
				ok: false,
				error: /timed out/i.test(message)
					? `Timed out after ${node.timeoutMinutes} minutes.`
					: message,
			}
		}
		// Reported outside the turn's own step, so a lost report never fails, or reruns, a turn already paid for.
		if (value.ok) {
			const { text, outputJson, costMicroUsd } = value
			await step.do(`${node.id}:done`, REPORT, async () => {
				await this.agent.completeWorkflowStep({
					runId: params.runId,
					stepId: node.id,
					text,
					outputJson,
					costMicroUsd,
				})
			})
		}
		return value
	}

	/** One attempt. Throws only what is worth retrying; a refusal is a value, which ends the step. */
	async #runTurn(options: {
		params: HareWorkflowParams
		node: StepOf<'agent'>
		prompt: string
	}): Promise<StepValue> {
		const { params, node, prompt } = options
		const { runId, owner } = params
		const stepId = node.id
		// Overlap the DO step-begin RPC with the D1 membership lookup; preserve `ended` short-circuit precedence.
		const [begun, roleResult] = await Promise.all([
			this.#begin({ runId, stepId, status: 'running' }),
			memberRoleForOrg(createDb(this.env.DB), {
				organizationId: owner.orgId,
				userId: owner.userId,
			}).then(
				(role) => ({ ok: true as const, role }),
				(error: unknown) => ({ ok: false as const, error }),
			),
		])
		if (begun.state === 'ended') return begun.value
		if (!roleResult.ok) throw roleResult.error
		if (roleResult.role === null)
			return { ok: false, error: 'The member who started this run has left the organization.' }

		const run = await executeAgentRun(
			{
				...owner,
				agentId: node.agentId ?? owner.agentId,
				prompt,
				idempotencyKey: stepTurnKey(runId, stepId),
			},
			this.env,
			{ origin: params.trigger === 'api' ? 'api' : 'event' },
		)
		if (!run.ok) return { ok: false, error: safeError(run.message, this.env) }
		const { status, outputJson, costMicroUsd } = run.result
		if (status !== 'completed') throw new Error('The agent turn was stopped before it finished.')
		if (
			outputJson !== null &&
			(outputJson.length > MAX_OUTPUT_BYTES ||
				(outputJson.length * 3 > MAX_OUTPUT_BYTES &&
					textEncoder.encode(outputJson).length > MAX_OUTPUT_BYTES))
		)
			return {
				ok: false,
				error: `The structured output is larger than ${MAX_OUTPUT_BYTES / 1024} KiB.`,
			}
		const text = truncateText({ text: run.result.text, limit: WORKFLOW_LIMITS.outputChars })
		return { ok: true, text, outputJson, costMicroUsd }
	}

	async #approvalStep(options: {
		runId: string
		step: AgentWorkflowStep
		node: StepOf<'approval'>
		message: string
	}): Promise<StepValue> {
		const { runId, step, node, message } = options
		const stepId = node.id
		const begun = await step.do(`${stepId}:ask`, REPORT, () =>
			this.#begin({ runId, stepId, status: 'waiting', text: message }),
		)
		if (begun.state === 'ended') return begun.value
		await step
			.waitForEvent(`${stepId}:answer`, {
				type: approvalEventType(stepId),
				timeout: `${node.timeoutHours} hours`,
			})
			// The agent holds the answer, so a wait that timed out as one arrived still honours it.
			.catch(() => undefined)
		return step.do(`${stepId}:close`, REPORT, () =>
			plain<StepValue>(
				this.agent.closeWorkflowApproval({
					runId,
					stepId,
					timeoutError: `Not answered within ${node.timeoutHours} hours.`,
				}),
			),
		)
	}

	async #sleepStep(options: {
		runId: string
		step: AgentWorkflowStep
		node: StepOf<'sleep'>
	}): Promise<StepValue> {
		const { runId, step, node } = options
		const stepId = node.id
		const begun = await step.do(`${stepId}:begin`, REPORT, () =>
			this.#begin({ runId, stepId, status: 'waiting' }),
		)
		if (begun.state === 'ended') return begun.value
		await step.sleep(`${stepId}:sleep`, `${node.minutes} minutes`)
		const slept = { text: null, outputJson: null, costMicroUsd: 0 }
		await step.do(`${stepId}:wake`, REPORT, async () => {
			await this.agent.completeWorkflowStep({ runId, stepId, ...slept })
		})
		return { ok: true, ...slept, text: '' }
	}
}

function resultOf(value: Extract<StepValue, { ok: true }>): StepResult {
	return {
		text: value.text,
		output: value.outputJson === null ? null : (JSON.parse(value.outputJson) as unknown),
		costMicroUsd: value.costMicroUsd,
	}
}

/** Copies an RPC result, whose disposer a durable step cannot store. */
async function plain<T>(result: PromiseLike<unknown>): Promise<T> {
	return JSON.parse(JSON.stringify(await result)) as T
}
