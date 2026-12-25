// The one fixed engine behind durable agent workflows: runs a run's step list as Cloudflare Workflows steps.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import {
	createDb,
	getWorkflowRun,
	isActiveWorkflowStatus,
	memberRoleForOrg,
	updateActiveWorkflowRun,
} from '@hare/data'
import { executeAgentRun } from './runs'
import {
	approvalEventType,
	renderPrompt,
	type WorkflowStepDefinition,
	type WorkflowStepResult,
	workflowSteps,
} from './workflow-steps'

/** Keeps a full run's results inside D1's 2 MB row limit. */
const MAX_OUTPUT_CHARS = 20_000

/**
 * A retry re-sends the same idempotency key, so it joins a turn that is still running (a long one outlives
 * the timeout). Only a turn that failed before finishing a step runs again, so nothing is charged twice.
 */
const AGENT_STEP = {
	retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' },
	timeout: '30 minutes',
} as const

type Owner = { orgId: string; agentId: string; userId: string }
type RunPatch = Parameters<typeof updateActiveWorkflowRun>[1]['set']

export class AgentWorkflow extends WorkflowEntrypoint<Env> {
	override async run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep): Promise<void> {
		const runId = event.instanceId
		// Engine step names with a colon cannot collide with step ids.
		const run = await step.do('run:load', () => this.#loadRun(runId))
		const results: WorkflowStepResult[] = []
		try {
			for (const def of run.steps) {
				const result = await this.#runStep({ runId, owner: run.owner, def, results, step })
				results.push(result)
				if (result.type === 'approval' && !result.approved) {
					await step.do('run:rejected', () => this.#save(runId, { status: 'rejected', results }))
					return
				}
			}
		} catch (error) {
			// The engine prefixes an error that ended a step with its class name.
			const message = (error instanceof Error ? error.message : String(error)).replace(
				/^NonRetryableError: /,
				'',
			)
			await step.do('run:failed', async () => {
				await updateActiveWorkflowRun(createDb(this.env.DB), {
					id: runId,
					set: { status: 'failed', error: message },
				})
			})
			throw error
		}
		await step.do('run:completed', () =>
			this.#save(runId, { status: 'completed', results, currentStepId: null }),
		)
	}

	async #loadRun(runId: string): Promise<{ owner: Owner; steps: WorkflowStepDefinition[] }> {
		const row = await getWorkflowRun(createDb(this.env.DB), runId)
		if (!row || !isActiveWorkflowStatus(row.status)) {
			throw new NonRetryableError('This workflow run does not exist or has already finished.')
		}
		return {
			owner: { orgId: row.organizationId, agentId: row.agentId, userId: row.userId },
			steps: workflowSteps.parse(row.steps),
		}
	}

	/** Writes progress. A run that was terminated or deleted in the meantime stops here. */
	async #save(runId: string, set: RunPatch): Promise<void> {
		const active = await updateActiveWorkflowRun(createDb(this.env.DB), { id: runId, set })
		if (!active) throw new NonRetryableError('This workflow run was stopped.')
	}

	async #runStep(options: {
		runId: string
		owner: Owner
		def: WorkflowStepDefinition
		results: WorkflowStepResult[]
		step: WorkflowStep
	}): Promise<WorkflowStepResult> {
		const { runId, owner, def, results, step } = options
		const enter = (status: 'running' | 'sleeping' | 'waiting') =>
			this.#save(runId, { status, currentStepId: def.id, results, approvalAnswer: null })

		if (def.type === 'agent') {
			const prompt = renderPrompt({ prompt: def.prompt, results })
			return step.do(def.id, AGENT_STEP, async () => {
				await enter('running')
				return this.#runAgentTurn({ runId, owner, id: def.id, prompt })
			})
		}
		if (def.type === 'sleep') {
			await step.do(`enter:${def.id}`, () => enter('sleeping'))
			await step.sleep(def.id, def.seconds * 1000)
			return { id: def.id, type: 'sleep' }
		}
		await step.do(`enter:${def.id}`, () => enter('waiting'))
		const answer = await step
			.waitForEvent<{ approved: boolean }>(def.id, {
				type: approvalEventType(def.id),
				timeout: def.timeoutSeconds * 1000,
			})
			.catch((cause: unknown) => {
				throw new Error(`Approval "${def.id}" was not answered in time.`, { cause })
			})
		return { id: def.id, type: 'approval', approved: answer.payload.approved }
	}

	async #runAgentTurn(options: {
		runId: string
		owner: Owner
		id: string
		prompt: string
	}): Promise<WorkflowStepResult> {
		const { runId, owner, id, prompt } = options
		// A run can outlive the membership it was started with, and each turn spends the org's credits.
		const role = await memberRoleForOrg(createDb(this.env.DB), {
			organizationId: owner.orgId,
			userId: owner.userId,
		})
		if (!role) throw new NonRetryableError('The run’s owner is no longer in this organization.')

		const turn = await executeAgentRun(
			{ ...owner, prompt, idempotencyKey: `workflow:${runId}:${id}` },
			this.env,
		)
		if (!turn.ok) throw new NonRetryableError(turn.message)
		const { status, text, outputJson, model, answeredBy, costMicroUsd } = turn.result
		if (status !== 'completed') throw new NonRetryableError(`The agent turn ended as ${status}.`)
		const output = outputJson ?? text
		return {
			id,
			type: 'agent',
			output: output.slice(0, MAX_OUTPUT_CHARS),
			truncated: output.length > MAX_OUTPUT_CHARS,
			model: answeredBy ?? model,
			costMicroUsd,
		}
	}
}
