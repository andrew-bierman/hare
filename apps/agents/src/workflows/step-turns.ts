// The agent turn behind one workflow step. Its idempotency key comes from the run and step ids alone, so a
// Workflow replay or retry rejoins the turn it already started instead of paying for another.
import { createDb, loadAgentAccess } from '@hare/data'
import { redact } from '@hare/kit'
import { agentRunInstanceName } from '../runs'
import type { RunOwner } from './store'

export const stepTurnKey = (runId: string, stepId: string) => `workflow:${runId}:${stepId}`

/**
 * Step-boundary fence for background tool completions (`#706`).
 * Holds late-arriving detached tool completion deliveries while a workflow step is transitioning
 * so they never race or corrupt a step boundary.
 */
export class StepBoundaryFence {
	readonly #active = new Set<string>()
	readonly #waiters: Array<() => void> = []

	enter(stepKey: string) {
		this.#active.add(stepKey)
	}

	leave(stepKey: string) {
		this.#active.delete(stepKey)
		if (this.#active.size === 0 && this.#waiters.length > 0) {
			const waiters = this.#waiters.splice(0)
			for (const wake of waiters) wake()
		}
	}

	get isFenced(): boolean {
		return this.#active.size > 0
	}

	async runBehindFence<T>(fn: () => Promise<T>): Promise<T> {
		if (this.#active.size > 0) {
			await new Promise<void>((resolve) => this.#waiters.push(resolve))
		}
		return fn()
	}
}

/**
 * Stops the step's turn if it is still going, keeps the key from starting another, and returns everything
 * the step spent. Zero for an agent outside the organization, whose instances are never touched.
 */
export async function stopStepTurn(options: {
	env: Env
	owner: RunOwner
	agentId: string
	runId: string
	stepId: string
}): Promise<number> {
	const { env, owner, agentId, runId, stepId } = options
	// Overlap the D1 access check with the SHA-256 instance-name derivation.
	const [agent, name] = await Promise.all([
		loadAgentAccess(createDb(env.DB), {
			agentId,
			organizationId: owner.orgId,
		}),
		agentRunInstanceName({
			agentId,
			userId: owner.userId,
			idempotencyKey: stepTurnKey(runId, stepId),
		}),
	])
	if (!agent) return 0
	return env.HareChat.get(env.HareChat.idFromName(name)).stopIsolatedRun()
}

const MAX_ERROR_CHARS = 500
const STACK_FRAME_RE = /\n\s+at /

function extractErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message
	if (typeof error === 'string') return error
	if (error === null || error === undefined) return ''
	if (typeof error === 'object') {
		const record = error as { message?: unknown }
		if (typeof record.message === 'string') return record.message
		try {
			return JSON.stringify(error)
		} catch {
			return ''
		}
	}
	return typeof error === 'number' || typeof error === 'boolean' ? String(error) : ''
}

/** An error's message as a member may read it: no stack, no secrets, bounded. */
export function safeError(error: unknown, env: Env): string {
	const message = extractErrorMessage(error)
	const stackIdx = message.search(STACK_FRAME_RE)
	const withoutStack = stackIdx === -1 ? message : message.slice(0, stackIdx)
	const text = redact(withoutStack, [
		env.BYOK_KEK,
		env.WEBHOOK_KEK,
		env.MCP_SECRET_KEK,
		env.VAPID_PRIVATE_KEY,
	]).trim()
	return text.slice(0, MAX_ERROR_CHARS) || 'Unknown error.'
}
