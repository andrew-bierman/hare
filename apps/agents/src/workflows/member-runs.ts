// A member's workflow runs, inside that member's HareChat instance: starts the Workflow instances, answers for
// their state and takes the reports the Workflow sends back.
import {
	isRunActive,
	type AgentWorkflowDefinition,
	type WorkflowRpcErrorStatus,
	type WorkflowRpcResponse,
	type WorkflowRunSummary,
	type WorkflowRunTrigger,
	type WorkflowRunView,
} from '@hare/definition'
import type { AgentInstance } from '@hare/data'
import type { Agent } from 'agents'
import { describeError } from '../describe-error'
import { agentRunInstanceName } from '../runs'
import { safeError, stepTurnKey, stopStepTurn } from './step-turns'
import { type RunOwner, type RunRow, type Sql, WorkflowRunStore } from './store'

export const WORKFLOW_BINDING = 'HARE_WORKFLOW'
const MAX_ACTIVE_RUNS = 5
/** Reads of an active run check its Workflow instance at most this often. */
const CHECK_EVERY_MS = 15_000
/** An instance may not be visible right after it is created. */
const MISSING_GRACE_MS = 60_000
/** How long after a step ends its turn, if it could not be stopped, is tried again. */
const STOP_RETRY_MS = 3_600_000

export interface HareWorkflowParams {
	runId: string
	owner: RunOwner
	/** Snapshot taken at start: a later save does not change this run. */
	definition: AgentWorkflowDefinition
	trigger: WorkflowRunTrigger
	input: string
}

/** What a step's result looks like over RPC. */
export type StepValue =
	| { ok: true; text: string; outputJson: string | null; costMicroUsd: number }
	| { ok: false; error: string }

export type BeginStepResult = { state: 'started' } | { state: 'ended'; value: StepValue }

export const RUN_ENDED = 'The run has already ended.'

export const approvalEventType = (stepId: string) => `approval-${stepId}`

export interface StartRunInput {
	owner: RunOwner
	definition: AgentWorkflowDefinition
	trigger: WorkflowRunTrigger
	input: string
	/** Unique per trigger: a member's own key never meets a webhook's or a schedule's. */
	idempotencyKey?: string
}

const refuse = (status: WorkflowRpcErrorStatus, message: string) =>
	({ ok: false, status, message }) as const
const answer = <T>(result: T): WorkflowRpcResponse<T> => ({
	ok: true,
	resultJson: JSON.stringify(result),
})

const isMissing = (error: unknown) =>
	/not[_ ]found/i.test(error instanceof Error ? error.message : String(error))

export interface ApprovalNeeded {
	runId: string
	workflow: string
	message: string | null
}

export class MemberWorkflowRuns {
	readonly #agent: Agent<Env>
	readonly #env: Env
	readonly #store: WorkflowRunStore
	readonly #onApprovalNeeded: (approval: ApprovalNeeded) => void
	/** Runs whose instance this object is creating right now. */
	readonly #creating = new Map<string, Promise<unknown>>()
	/** Runs that have ended while their turns are still being stopped, which is what records their cost. */
	readonly #settling = new Map<string, Promise<unknown>>()

	constructor(options: {
		agent: Agent<Env>
		env: Env
		onApprovalNeeded: (approval: ApprovalNeeded) => void
	}) {
		this.#onApprovalNeeded = options.onApprovalNeeded
		this.#agent = options.agent
		this.#env = options.env
		this.#store = new WorkflowRunStore(options.agent.sql.bind(options.agent) as Sql)
	}

	// Called by the entrypoint for the member.

	async start(options: StartRunInput): Promise<WorkflowRpcResponse<WorkflowRunView>> {
		const { owner, definition, trigger, input, idempotencyKey } = options
		const key = idempotencyKey ? `${trigger}:${idempotencyKey}` : null
		const evaluateKnown = (run: RunRow | undefined) => {
			if (!run) return undefined
			// A redelivered event is signed with a new timestamp, and a task may be edited: the key alone counts.
			if (trigger !== 'api') return answer(this.#store.view(run))
			return run.workflow === definition.name && run.input === input
				? answer(this.#store.view(run))
				: refuse('CONFLICT', 'This idempotency key was used for a different run.')
		}
		const known = () => evaluateKnown(key ? this.#store.runByKey(key) : undefined)
		const earlier = key ? this.#store.runByKey(key) : undefined
		if (earlier) {
			if (earlier.status === 'queued' && !this.#creating.has(earlier.runId)) {
				await this.#dropUnstarted(earlier)
				const repeated = known()
				if (repeated) return repeated
			} else {
				const repeated = evaluateKnown(earlier)
				if (repeated) return repeated
			}
		}
		const activeRuns = this.#store.active()
		if (activeRuns.length >= MAX_ACTIVE_RUNS) {
			await Promise.all(activeRuns.map((run) => this.#check(run, { force: true })))
			// Another start may have run during the check.
			const raced = known()
			if (raced) return raced
			if (this.#store.active().length >= MAX_ACTIVE_RUNS)
				return refuse(
					'TOO_MANY_REQUESTS',
					`At most ${MAX_ACTIVE_RUNS} workflow runs can be active at once.`,
				)
		}

		const runId = crypto.randomUUID()
		this.#store.insert({
			runId,
			owner,
			workflow: definition.name,
			trigger,
			input,
			idempotencyKey: key,
			steps: definition.steps,
		})
		for (const old of this.#store.prune()) this.#agent.deleteWorkflow(old)
		const params: HareWorkflowParams = { runId, owner, definition, trigger, input }
		try {
			const created = this.#agent.runWorkflow(WORKFLOW_BINDING, params, {
				id: runId,
				agentBinding: 'HareChat',
			})
			this.#creating.set(runId, created)
			await created
		} catch (error) {
			console.error('Starting a workflow run failed', describeError(error))
			// If the instance was created after all, it finds its run ended and stops at its first step.
			this.#store.endRun({
				runId,
				status: 'failed',
				error: 'The workflow could not be started.',
				releaseKey: true,
			})
		} finally {
			this.#creating.delete(runId)
		}
		return this.#view(runId)
	}

	/**
	 * Starts the run for a webhook event or a schedule occurrence, once per key. Throws when there is no run
	 * for the key afterwards, so the caller can report it and the event can be delivered again.
	 */
	async trigger(options: StartRunInput & { idempotencyKey: string }) {
		const started = await this.start(options)
		if (!started.ok) throw new Error(started.message)
		const run = () => this.#store.runByKey(`${options.trigger}:${options.idempotencyKey}`)
		// A repeat that arrives while the first is being created shares its fate.
		await this.#creating.get(run()?.runId ?? '')
		if (!run()) throw new Error('The workflow could not be started.')
	}

	/**
	 * Gives up a run the object recorded and then died before creating, so its key can start again. If the
	 * instance exists after all, it finds its run ended and stops at its first step.
	 */
	async #dropUnstarted(run: RunRow) {
		const { runId } = run
		if (run.status !== 'queued' || this.#creating.has(runId)) return
		try {
			await this.#agent.getWorkflowStatus(WORKFLOW_BINDING, runId)
		} catch (error) {
			if (!isMissing(error)) {
				// Unclear: a member sees the run as it is, but an event must not be taken for started.
				if (run.trigger === 'api') return
				throw error
			}
			// It may have begun during the check.
			if (this.#store.run(runId)?.status !== 'queued') return
			this.#store.endRun({
				runId,
				status: 'failed',
				error: 'The workflow could not be started.',
				releaseKey: true,
			})
		}
	}

	async get(runId: string): Promise<WorkflowRpcResponse<WorkflowRunView>> {
		const run = this.#store.run(runId)
		if (run) await this.#check(run)
		// A client stops polling a run it reads as ended, so it must not read one short of its cost.
		await this.#settling.get(runId)
		return this.#view(runId)
	}

	async list(limit: number): Promise<WorkflowRpcResponse<WorkflowRunSummary[]>> {
		await Promise.all(this.#store.active().map((run) => this.#check(run)))
		await Promise.all(this.#settling.values())
		return answer(this.#store.recentSummaries(limit))
	}

	async cancel(runId: string): Promise<WorkflowRpcResponse<WorkflowRunView>> {
		const run = this.#store.run(runId)
		if (!run) return this.#view(runId)
		if (!(await this.#endRun(run, { status: 'cancelled', terminate: true })))
			return refuse('CONFLICT', RUN_ENDED)
		return this.#view(runId)
	}

	/**
	 * For an instance about to be destroyed: ends its active runs and returns the isolated instances its
	 * workflow steps ran in.
	 */
	async endAll(): Promise<AgentInstance[]> {
		await Promise.all(
			this.#store
				.active()
				.map((run) => this.#endRun(run, { status: 'cancelled', terminate: true })),
		)
		return Promise.all(
			this.#store.startedAgentSteps().map(async ({ runId, stepId, ...owner }) => {
				const idempotencyKey = stepTurnKey(runId, stepId)
				return { ...owner, name: await agentRunInstanceName({ ...owner, idempotencyKey }) }
			}),
		)
	}

	async decide(options: {
		runId: string
		stepId: string
		approved: boolean
		reason?: string
	}): Promise<WorkflowRpcResponse<WorkflowRunView>> {
		const { runId, stepId, approved } = options
		const run = this.#store.run(runId)
		if (!run) return this.#view(runId)
		const step = this.#store.step(runId, stepId)
		if (step?.type !== 'approval') return refuse('NOT_FOUND', 'Approval step not found.')
		if (!isRunActive(run.status) || step.status !== 'waiting')
			return refuse('CONFLICT', 'This step is not waiting for an answer.')
		const reason = options.reason?.trim()
		// The row is the decision; the event only wakes the Workflow, which then reads the row.
		this.#store.endStep({
			runId,
			stepId,
			end: approved
				? { status: 'completed', text: reason || 'Approved' }
				: { status: 'failed', text: step.text, error: reason ? `Rejected: ${reason}` : 'Rejected' },
			eventPending: true,
		})
		// Set before sending: if this instance dies in between, the check finds the pending answer and sends it.
		await this.#agent.schedule(30, 'checkWorkflowRun' as keyof Agent<Env>, runId)
		await this.#sendDecision(runId, stepId)
		return this.#view(runId)
	}

	// Called by HareWorkflow, always from inside a durable step.

	begin(options: {
		runId: string
		stepId: string
		status: 'running' | 'waiting'
		text?: string
	}): BeginStepResult {
		const { runId, stepId, status, text = null } = options
		const run = this.#store.run(runId)
		const step = this.#store.step(runId, stepId)
		if (!run || !step || !isRunActive(run.status))
			return { state: 'ended', value: { ok: false, error: RUN_ENDED } }
		if (step.endedAt !== null) return { state: 'ended', value: this.#valueOf(runId, stepId) }
		this.#store.begin({ runId, stepId, status, text })
		// A replay finds the step waiting already, so the member hears about it once.
		if (step.type === 'approval' && step.status === 'pending' && status === 'waiting') {
			try {
				this.#onApprovalNeeded({ runId, workflow: run.workflow, message: text })
			} catch (error) {
				console.error('Telling the member about a workflow approval failed', describeError(error))
			}
		}
		return { state: 'started' }
	}

	complete(options: {
		runId: string
		stepId: string
		text: string | null
		outputJson: string | null
		costMicroUsd: number
	}) {
		const { runId, stepId, ...result } = options
		// A run cancelled as its turn finished still shows what the turn cost.
		if (!this.#store.endStep({ runId, stepId, end: { status: 'completed', ...result } }))
			this.#store.raiseStepCost({ runId, stepId, costMicroUsd: result.costMicroUsd })
	}

	skip(options: { runId: string; stepId: string }) {
		this.#store.endStep({ ...options, end: { status: 'skipped' } })
	}

	/** Ends a step as failed, and with it the run when `fatal`; returns what the step spent. */
	async fail(options: {
		runId: string
		stepId: string
		error: string
		fatal: boolean
	}): Promise<number> {
		const { runId, stepId, error, fatal } = options
		this.#store.endStep({ runId, stepId, end: { status: 'failed', error } })
		const run = this.#store.run(runId)
		if (!run) return 0
		// Stopping the turn records what it spent, so it comes first: a run read as ended is not polled again.
		await this.#stopTurn(run, stepId)
		if (fatal) await this.#endRun(run, { status: 'failed', error: `Step "${stepId}": ${error}` })
		return this.#store.step(runId, stepId)?.costMicroUsd ?? 0
	}

	/** The answer to an approval whose wait is over; with none, the approval has timed out. */
	closeApproval(options: { runId: string; stepId: string; timeoutError: string }): StepValue {
		const { runId, stepId, timeoutError } = options
		this.#store.endStep({ runId, stepId, end: { status: 'failed', error: timeoutError } })
		this.#store.eventDelivered(runId, stepId)
		return this.#valueOf(runId, stepId)
	}

	finish(runId: string) {
		this.#store.endRun({ runId, status: 'completed' })
	}

	/**
	 * The Workflow's run() threw. The platform may still replay the instance (after losing its engine, say),
	 * so the run ends only once the instance itself is over: on the next read, or at the scheduled check.
	 */
	async onWorkflowError(runId: string) {
		const run = this.#store.run(runId)
		if (!run || !isRunActive(run.status)) return
		this.#store.checked(runId, 0)
		await this.#agent.schedule(30, 'checkWorkflowRun' as keyof Agent<Env>, runId)
	}

	async check(runId: string) {
		const run = this.#store.run(runId)
		if (!run) return
		if (run.endedAt === null) await this.#check(run, { force: true })
		// Also scheduled because a turn could not be stopped, which a `continue` step's failure leaves behind in a
		// run that is still active; stopping one twice changes nothing.
		const since = Date.now() - STOP_RETRY_MS
		const unfinished = this.#store
			.steps(runId)
			.filter(
				(s) =>
					s.startedAt !== null &&
					s.endedAt !== null &&
					s.endedAt >= since &&
					s.status !== 'completed',
			)
		await Promise.all(unfinished.map((s) => this.#stopTurn(run, s.stepId)))
	}

	#view(runId: string): WorkflowRpcResponse<WorkflowRunView> {
		const run = this.#store.run(runId)
		return run ? answer(this.#store.view(run)) : refuse('NOT_FOUND', 'Workflow run not found.')
	}

	#valueOf(runId: string, stepId: string): StepValue {
		const step = this.#store.step(runId, stepId)
		if (step?.status !== 'completed') return { ok: false, error: step?.error ?? RUN_ENDED }
		return {
			ok: true,
			text: step.text ?? '',
			outputJson: step.outputJson,
			costMicroUsd: step.costMicroUsd,
		}
	}

	/**
	 * Ends the run and the turns still going, so nothing keeps spending. Only a cancel terminates the instance: a
	 * failed run's is making this call and ends by itself, and a checked one is over already.
	 */
	async #endRun(
		run: RunRow,
		options: {
			status: 'failed' | 'cancelled'
			error?: string
			terminate?: boolean
			releaseKey?: boolean
		},
	) {
		const { runId } = run
		const { terminate = false, ...end } = options
		const running = this.#store.steps(runId).filter((s) => s.status === 'running')
		if (!this.#store.endRun({ runId, ...end })) return false
		// Ended first so nothing new starts; reads wait for the stops below, which never reject.
		const stops = Promise.all(running.map((step) => this.#stopTurn(run, step.stepId))).finally(
			() => {
				if (this.#settling.get(runId) === stops) this.#settling.delete(runId)
			},
		)
		this.#settling.set(runId, stops)
		await Promise.all([
			stops,
			terminate &&
				this.#agent.terminateWorkflow(runId).catch((error: unknown) => {
					console.warn(
						`Terminating workflow run ${runId} failed; it stops at its next step`,
						describeError(error),
					)
				}),
		])
		return true
	}

	async #stopTurn(run: RunRow, stepId: string) {
		const { runId } = run
		const agentId = this.#store.step(runId, stepId)?.agentId
		if (!agentId) return
		try {
			const costMicroUsd = await stopStepTurn({
				env: this.#env,
				owner: run,
				agentId,
				runId,
				stepId,
			})
			this.#store.raiseStepCost({ runId, stepId, costMicroUsd })
		} catch (error) {
			console.error(
				`Stopping the turn of workflow step ${runId}/${stepId} failed`,
				describeError(error),
			)
			// The turn may still be spending, so try again.
			await this.#agent.schedule(30, 'checkWorkflowRun' as keyof Agent<Env>, runId)
		}
	}

	async #sendDecision(runId: string, stepId: string) {
		try {
			await this.#agent.sendWorkflowEvent(WORKFLOW_BINDING, runId, {
				type: approvalEventType(stepId),
				payload: {},
			})
			this.#store.eventDelivered(runId, stepId)
		} catch (error) {
			console.error(
				'Sending a workflow approval failed; the next check sends it again',
				describeError(error),
			)
			await this.#agent.schedule(30, 'checkWorkflowRun' as keyof Agent<Env>, runId)
		}
	}

	/** Ends an active run whose Workflow instance is over or gone, and resends answers that did not arrive. */
	async #check(run: RunRow, options: { force?: boolean } = {}) {
		const { runId } = run
		if (!isRunActive(run.status)) return
		if (!options.force && Date.now() - run.checkedAt < CHECK_EVERY_MS) return
		this.#store.checked(runId)
		let status: string
		let failure: unknown
		try {
			const instance = await this.#agent.getWorkflowStatus(WORKFLOW_BINDING, runId)
			status = instance.status
			failure = instance.error
		} catch (error) {
			if (!isMissing(error)) {
				console.error(`Checking workflow run ${runId} failed`, describeError(error))
				return
			}
			status = 'unknown'
		}
		if (status === 'unknown' && Date.now() - run.createdAt < MISSING_GRACE_MS) return
		if (status === 'terminated') {
			await this.#endRun(run, { status: 'cancelled', error: 'The workflow was terminated.' })
		} else if (status === 'errored') {
			const message = (failure as { message?: string } | undefined)?.message
			await this.#endRun(run, {
				status: 'failed',
				error: `The workflow stopped: ${safeError(message, this.#env)}`,
			})
		} else if (status === 'complete' || status === 'unknown') {
			await this.#endRun(run, {
				status: 'failed',
				error: 'The workflow stopped unexpectedly.',
				// It has no instance and never began, so a repeat of the request may start it again.
				releaseKey: status === 'unknown' && run.status === 'queued',
			})
		} else {
			await Promise.all(
				this.#store
					.steps(runId)
					.filter((step) => step.eventPending)
					.map((step) => this.#sendDecision(runId, step.stepId)),
			)
		}
	}
}
