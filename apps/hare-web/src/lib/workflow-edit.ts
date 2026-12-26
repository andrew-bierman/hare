// Pure edits of a workflow's step list for the settings editor. They keep what the graph already says true:
// a renamed step keeps its references, and a removed one leaves its place in the order to the step before it.
// `AgentWorkflowDefinition` stays the only judge of the result, so an edit never rejects anything.
import { type AgentDefinition, WORKFLOW_LIMITS, workflowTemplateRefs } from '@hare/definition'

export type Workflow = AgentDefinition['workflows'][number]
export type WorkflowStep = Workflow['steps'][number]
export type WorkflowStepType = WorkflowStep['type']
export type WorkflowCondition = NonNullable<WorkflowStep['when']>

export const canAddWorkflow = (workflows: readonly Workflow[]) =>
	workflows.length < WORKFLOW_LIMITS.workflowsPerAgent
export const canAddStep = (workflow: Workflow) => workflow.steps.length < WORKFLOW_LIMITS.steps

/** `base`, or `base` with the first free number after it. */
function unusedName(options: { base: string; separator: string; taken: Iterable<string> }) {
	const taken = new Set(options.taken)
	if (!taken.has(options.base)) return options.base
	let n = 2
	while (taken.has(`${options.base}${options.separator}${n}`)) n++
	return `${options.base}${options.separator}${n}`
}

const STEP_BASE_ID: Record<WorkflowStepType, string> = {
	agent: 'step',
	approval: 'approval',
	sleep: 'wait',
}

function blankStep(options: { type: WorkflowStepType; id: string; needs: string[] }): WorkflowStep {
	const { type, id, needs } = options
	const base = { id, needs, join: 'all' as const }
	switch (type) {
		case 'agent':
			return { ...base, type, prompt: '', retries: 2, timeoutMinutes: 10, onError: 'fail' }
		case 'approval':
			return { ...base, type, message: '', timeoutHours: 24 }
		case 'sleep':
			return { ...base, type, minutes: 60 }
	}
}

/** Adds a step that runs after the last one. */
export function addStep(options: { workflow: Workflow; type: WorkflowStepType }): Workflow {
	const { workflow, type } = options
	const last = workflow.steps.at(-1)
	const id = unusedName({
		base: STEP_BASE_ID[type],
		separator: '_',
		taken: workflow.steps.map((step) => step.id),
	})
	const step = blankStep({ type, id, needs: last ? [last.id] : [] })
	return { ...workflow, steps: [...workflow.steps, step] }
}

/** Whether every step runs right after the one above it, so the list's order is the running order. */
function isChain(steps: readonly WorkflowStep[]) {
	return steps.every((step, i) => {
		const before = steps[i - 1]
		return before ? step.needs.length === 1 && step.needs[0] === before.id : step.needs.length === 0
	})
}

/** Moves a step up or down. In a plain sequence the running order follows; otherwise only the list does. */
export function moveStep(options: { workflow: Workflow; index: number; by: -1 | 1 }): Workflow {
	const { workflow, index, by } = options
	const steps = [...workflow.steps]
	const [moved] = steps.splice(index, 1)
	if (!moved || index + by < 0 || index + by > steps.length) return workflow
	steps.splice(index + by, 0, moved)
	if (!isChain(workflow.steps)) return { ...workflow, steps }
	return {
		...workflow,
		steps: steps.map((step, i) => {
			const before = steps[i - 1]
			return { ...step, needs: before ? [before.id] : [] }
		}),
	}
}

/**
 * Removes a step. The steps that ran after it now run after what it ran after. Text and conditions that used
 * its result are left as they are, for validation to point at.
 */
export function removeStep(options: { workflow: Workflow; index: number }): Workflow {
	const { workflow, index } = options
	const removed = workflow.steps[index]
	if (!removed) return workflow
	const steps = workflow.steps
		.filter((_, i) => i !== index)
		.map((step) => {
			if (!step.needs.includes(removed.id)) return step
			const needs = step.needs.flatMap((need) => (need === removed.id ? removed.needs : [need]))
			return { ...step, needs: [...new Set(needs)].filter((need) => need !== step.id) }
		})
	return { ...workflow, steps }
}

function renameInText(options: { text: string; from: string; to: string }) {
	const { text, from, to } = options
	let renamed = ''
	let copied = 0
	for (const ref of workflowTemplateRefs(text)) {
		if (ref.kind === 'invalid' || ref.kind === 'input' || ref.stepId !== from) continue
		const rest =
			ref.kind === 'text' ? '.text' : ref.path === null ? '.output' : `.output.${ref.path}`
		renamed += `${text.slice(copied, ref.start)}{{steps.${to}${rest}}}`
		copied = ref.end
	}
	return renamed + text.slice(copied)
}

/** Points every need, condition and template that names step `from` at `to`. */
function renameReferences(options: { step: WorkflowStep; from: string; to: string }): WorkflowStep {
	const { step, from, to } = options
	const base = {
		needs: step.needs.map((need) => (need === from ? to : need)),
		...(step.when && { when: step.when.step === from ? { ...step.when, step: to } : step.when }),
	}
	if (step.type === 'agent')
		return { ...step, ...base, prompt: renameInText({ text: step.prompt, from, to }) }
	if (step.type === 'approval')
		return { ...step, ...base, message: renameInText({ text: step.message, from, to }) }
	return { ...step, ...base }
}

/**
 * Gives the step at `index` the id `to`. `from` is the id its references use, which is not always the step's
 * own: while someone types, the id may be empty or another step's for a moment. References then stay on `from`,
 * so they are never mixed up with the other step's; `referencedAs` is what to pass as `from` next time.
 */
export function renameStep(options: {
	workflow: Workflow
	index: number
	from: string
	to: string
}): { workflow: Workflow; referencedAs: string } {
	const { workflow, index, from, to } = options
	const usable = to !== '' && !workflow.steps.some((step, i) => i !== index && step.id === to)
	const steps = workflow.steps.map((step, i) => {
		const kept = usable ? renameReferences({ step, from, to }) : step
		return i === index ? { ...kept, id: to } : kept
	})
	return { workflow: { ...workflow, steps }, referencedAs: usable ? to : from }
}

/** What typing or pasting into a step's name becomes: `Draft it!` is `draft_it`. */
export const toStepId = (typed: string) =>
	typed
		.toLowerCase()
		.replace(/[\s-]+/g, '_')
		.replace(/[^a-z0-9_]/g, '')
		.replace(/^[0-9_]+/, '')
		.slice(0, 32)

/** The same for a workflow's name, which takes dashes: `Weekly report` is `weekly-report`. */
export const toWorkflowName = (typed: string) =>
	typed
		.toLowerCase()
		.replace(/[\s_]+/g, '-')
		.replace(/[^a-z0-9-]/g, '')
		.replace(/^[0-9-]+/, '')
		.slice(0, 48)

/** The steps that are sure to have settled before this one starts, in list order. */
export function stepsBefore(options: { workflow: Workflow; index: number }): WorkflowStep[] {
	const { steps } = options.workflow
	const needsOf = new Map(steps.map((step) => [step.id, step.needs]))
	const before = new Set<string>()
	const queue = [...(steps[options.index]?.needs ?? [])]
	for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
		if (before.has(id)) continue
		before.add(id)
		queue.push(...(needsOf.get(id) ?? []))
	}
	return steps.filter((step, i) => i !== options.index && before.has(step.id))
}

/** The steps this one may be set to run after: any that does not itself wait for this one. */
export function possibleNeeds(options: { workflow: Workflow; index: number }): WorkflowStep[] {
	const { workflow, index } = options
	const own = workflow.steps[index]
	if (!own) return []
	return workflow.steps.filter(
		(_, i) =>
			i !== index && !stepsBefore({ workflow, index: i }).some((step) => step.id === own.id),
	)
}

/** Whether a typed value reads as JSON's number, boolean or null rather than as text. */
function jsonScalar(text: string): number | boolean | null | undefined {
	if (text === 'true') return true
	if (text === 'false') return false
	if (text === 'null') return null
	return text !== '' && String(Number(text)) === text && Number.isFinite(Number(text))
		? Number(text)
		: undefined
}

/**
 * A condition's value as its text box shows it. Compared with a field of structured output, `5` and `"5"`
 * differ, so text that would read as another type is quoted. A reply is always text, so nothing is there.
 */
export function conditionValueText(condition: Pick<WorkflowCondition, 'path' | 'value'>): string {
	const { path, value } = condition
	if (value === undefined) return ''
	if (typeof value !== 'string') return String(value)
	return path !== undefined && jsonScalar(value) !== undefined ? `"${value}"` : value
}

/** The value typed into that text box. */
export function parseConditionValue(options: {
	path: string | undefined
	text: string
}): WorkflowCondition['value'] {
	const { path, text } = options
	if (path === undefined) return text
	const quoted = /^"(.*)"$/.exec(text)?.[1]
	if (quoted !== undefined && jsonScalar(quoted) !== undefined) return quoted
	const scalar = jsonScalar(text)
	return scalar === undefined ? text : scalar
}

export const WORKFLOW_STARTERS = [
	{ id: 'blank', label: 'Blank' },
	{ id: 'draft-approve-send', label: 'Draft, approve, send' },
] as const
export type WorkflowStarterId = (typeof WORKFLOW_STARTERS)[number]['id']

/** A new workflow from a starter, named so it does not clash with the ones there. */
export function starterWorkflow(options: {
	starter: WorkflowStarterId
	workflows: readonly Workflow[]
}): Workflow {
	const { starter, workflows } = options
	const base = starter === 'blank' ? 'workflow' : starter
	const name = unusedName({ base, separator: '-', taken: workflows.map((w) => w.name) })
	const workflow: Workflow = {
		name,
		description: '',
		maxConcurrency: 3,
		triggers: { webhook: false },
		steps: [],
	}
	if (starter === 'blank') return addStep({ workflow, type: 'agent' })
	const draft = blankStep({ type: 'agent', id: 'draft', needs: [] })
	const approve = blankStep({ type: 'approval', id: 'approve', needs: ['draft'] })
	const send = blankStep({ type: 'agent', id: 'send', needs: ['approve'] })
	return {
		...workflow,
		description: 'Writes a draft, waits for your approval, then finishes the job.',
		steps: [
			{ ...draft, prompt: 'Write a draft for this request:\n\n{{input}}' } as WorkflowStep,
			{ ...approve, message: 'Go ahead with this draft?\n\n{{steps.draft.text}}' } as WorkflowStep,
			{
				...send,
				prompt:
					'The draft below was approved. Send or publish it as the request asks.\n\n{{steps.draft.text}}',
			} as WorkflowStep,
		],
	}
}
