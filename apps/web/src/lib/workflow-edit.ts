// Pure edits of a workflow's step list for the settings editor. They keep what the graph already says true:
// a renamed step keeps its references, and a removed one leaves its place in the order to the step before it.
// `AgentWorkflowDefinition` stays the only judge of the result, so an edit never rejects anything.
import {
	type AgentDefinition,
	upstreamSteps,
	WORKFLOW_LIMITS,
	workflowTemplateRefs,
} from '@hare/definition'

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

/** What a new step of each type starts with, besides its place in the workflow. */
const NEW_STEP: {
	[T in WorkflowStepType]: Omit<Extract<WorkflowStep, { type: T }>, 'id' | 'needs'>
} = {
	agent: {
		type: 'agent',
		join: 'all',
		prompt: '',
		retries: 2,
		timeoutMinutes: 10,
		onError: 'fail',
	},
	approval: { type: 'approval', join: 'all', message: '', timeoutHours: 24 },
	sleep: { type: 'sleep', join: 'all', minutes: 60 },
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
	const step: WorkflowStep = { ...NEW_STEP[type], id, needs: last ? [last.id] : [] }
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
 * so they are never mixed up with the other step's; `referencedAs` is what to pass as `from` next time. If
 * `from` is itself another step's id, the references are that step's and stay.
 */
export function renameStep(options: {
	workflow: Workflow
	index: number
	from: string
	to: string
}): { workflow: Workflow; referencedAs: string } {
	const { workflow, index, from, to } = options
	const isAnothers = (id: string) => workflow.steps.some((step, i) => i !== index && step.id === id)
	const usable = to !== '' && !isAnothers(to)
	const follow = usable && !isAnothers(from)
	const steps = workflow.steps.map((step, i) => {
		const kept = follow ? renameReferences({ step, from, to }) : step
		return i === index ? { ...kept, id: to } : kept
	})
	return { workflow: { ...workflow, steps }, referencedAs: usable ? to : from }
}

const STEP_ID_SPACE_DASH_RE = /[\s-]+/g
const STEP_ID_INVALID_RE = /[^a-z0-9_]/g
const STEP_ID_LEADING_RE = /^[0-9_]+/
const WORKFLOW_NAME_SPACE_UNDERSCORE_RE = /[\s_]+/g
const WORKFLOW_NAME_INVALID_RE = /[^a-z0-9-]/g
const WORKFLOW_NAME_LEADING_RE = /^[0-9-]+/
const QUOTED_CONDITION_RE = /^"(.*)"$/

/** What typing or pasting into a step's name becomes: `Draft it!` is `draft_it`. */
export const toStepId = (typed: string) =>
	typed
		.toLowerCase()
		.replace(STEP_ID_SPACE_DASH_RE, '_')
		.replace(STEP_ID_INVALID_RE, '')
		.replace(STEP_ID_LEADING_RE, '')
		.slice(0, 32)

/** The same for a workflow's name, which takes dashes: `Weekly report` is `weekly-report`. */
export const toWorkflowName = (typed: string) =>
	typed
		.toLowerCase()
		.replace(WORKFLOW_NAME_SPACE_UNDERSCORE_RE, '-')
		.replace(WORKFLOW_NAME_INVALID_RE, '')
		.replace(WORKFLOW_NAME_LEADING_RE, '')
		.slice(0, 48)

/** The steps that are sure to have settled before this one starts, in list order. */
export function stepsBefore(options: { workflow: Workflow; index: number }): WorkflowStep[] {
	const { steps } = options.workflow
	const needsOf = new Map(steps.map((step) => [step.id, step.needs]))
	const before = upstreamSteps(steps[options.index]?.needs ?? [], needsOf)
	return steps.filter((step, i) => i !== options.index && before.has(step.id))
}

/** The steps this one may be set to run after: any that does not itself wait for this one. */
export function possibleNeeds(options: { workflow: Workflow; index: number }): WorkflowStep[] {
	const { workflow, index } = options
	const { steps } = workflow
	const own = steps[index]
	if (!own) return []
	const needsOf = new Map<string, readonly string[]>()
	for (const step of steps) needsOf.set(step.id, step.needs)
	const dependentsOf = new Map<string, string[]>()
	for (const [id, needs] of needsOf) {
		for (const need of needs) {
			let list = dependentsOf.get(need)
			if (!list) {
				list = []
				dependentsOf.set(need, list)
			}
			list.push(id)
		}
	}
	const reachesOwn = new Set<string>([own.id])
	const queue: string[] = [own.id]
	for (let head = 0; head < queue.length; head += 1) {
		const dependents = dependentsOf.get(queue[head]!)
		if (!dependents) continue
		for (const dependent of dependents) {
			if (reachesOwn.has(dependent)) continue
			reachesOwn.add(dependent)
			queue.push(dependent)
		}
	}
	return steps.filter((step, i) => i !== index && !step.needs.some((need) => reachesOwn.has(need)))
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
	const quoted = QUOTED_CONDITION_RE.exec(text)?.[1]
	if (quoted !== undefined && jsonScalar(quoted) !== undefined) return quoted
	const scalar = jsonScalar(text)
	return scalar === undefined ? text : scalar
}

export const WORKFLOW_STARTERS = [
	{ id: 'blank', label: 'Blank' },
	{ id: 'draft-approve-send', label: 'Draft, approve, send' },
] as const
type WorkflowStarterId = (typeof WORKFLOW_STARTERS)[number]['id']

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
	return {
		...workflow,
		description: 'Writes a draft, waits for your approval, then finishes the job.',
		steps: [
			{
				...NEW_STEP.agent,
				id: 'draft',
				needs: [],
				prompt: 'Write a draft for this request:\n\n{{input}}',
			},
			{
				...NEW_STEP.approval,
				id: 'approve',
				needs: ['draft'],
				message: 'Go ahead with this draft?\n\n{{steps.draft.text}}',
			},
			{
				...NEW_STEP.agent,
				id: 'send',
				needs: ['approve'],
				prompt:
					'The draft below was approved. Send or publish it as the request asks.\n\n{{steps.draft.text}}',
			},
		],
	}
}
