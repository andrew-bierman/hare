// The JSON step list a durable agent workflow runs, and how one step's prompt uses an earlier step's output.
import { z } from 'zod'

const DAY_SECONDS = 24 * 60 * 60
const MAX_WAIT_SECONDS = 30 * DAY_SECONDS
/** The longest prompt `executeAgentRun` accepts. */
const MAX_RENDERED_CHARS = 32_000
const OUTPUT_REF = /\{\{\s*steps\.([a-z0-9_-]+)\.output\s*\}\}/g

/** Doubles as the engine's step name and part of its event type, neither of which allows other characters. */
const stepId = z
	.string()
	.regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, 'Step ids are 1-48 of a-z, 0-9, _ and -.')

const agentStep = z.strictObject({
	type: z.literal('agent'),
	id: stepId,
	/** May quote an earlier agent step as `{{steps.<id>.output}}`. */
	prompt: z.string().min(1).max(8_000),
})
const sleepStep = z.strictObject({
	type: z.literal('sleep'),
	id: stepId,
	seconds: z.int().min(1).max(MAX_WAIT_SECONDS),
})
const approvalStep = z.strictObject({
	type: z.literal('approval'),
	id: stepId,
	/** What the person is asked to approve. */
	message: z.string().min(1).max(2_000),
	timeoutSeconds: z.int().min(1).max(MAX_WAIT_SECONDS).default(DAY_SECONDS),
})

export const workflowSteps = z
	.array(z.discriminatedUnion('type', [agentStep, sleepStep, approvalStep]))
	.min(1)
	.max(20)
	.superRefine((steps, ctx) => {
		const seen = new Set<string>()
		const outputs = new Set<string>()
		for (const [index, step] of steps.entries()) {
			if (seen.has(step.id)) {
				ctx.addIssue({
					code: 'custom',
					path: [index, 'id'],
					message: `Step id "${step.id}" is used twice.`,
				})
			}
			seen.add(step.id)
			if (step.type !== 'agent') continue
			for (const [, ref = ''] of step.prompt.matchAll(OUTPUT_REF)) {
				if (outputs.has(ref)) continue
				ctx.addIssue({
					code: 'custom',
					path: [index, 'prompt'],
					message: `Step "${step.id}" uses the output of "${ref}", which is not an earlier agent step.`,
				})
			}
			outputs.add(step.id)
		}
	})

export type WorkflowStepDefinition = z.output<typeof workflowSteps>[number]

export type WorkflowStepResult =
	| {
			id: string
			type: 'agent'
			output: string
			/** The reply was longer than a run stores, and `output` is its start. */
			truncated: boolean
			model: string | null
			costMicroUsd: number
	  }
	| { id: string; type: 'sleep' }
	| { id: string; type: 'approval'; approved: boolean }

/**
 * Fills in `{{steps.<id>.output}}`, cutting each output to an equal share of the room a prompt has left.
 * Inserted text is never scanned again, so a reply cannot add references.
 */
export function renderPrompt(options: { prompt: string; results: WorkflowStepResult[] }): string {
	const refs = [...options.prompt.matchAll(OUTPUT_REF)].length
	const share = Math.floor((MAX_RENDERED_CHARS - options.prompt.length) / Math.max(refs, 1))
	return options.prompt.replace(OUTPUT_REF, (match, id: string) => {
		const result = options.results.find((r) => r.id === id)
		return result?.type === 'agent' ? result.output.slice(0, share) || '(no output)' : match
	})
}

export const approvalEventType = (id: string) => `approval-${id}`
