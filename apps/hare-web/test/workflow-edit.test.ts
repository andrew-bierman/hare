import { AgentWorkflowDefinition, WORKFLOW_LIMITS } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import {
	addStep,
	canAddStep,
	canAddWorkflow,
	conditionValueText,
	moveStep,
	parseConditionValue,
	possibleNeeds,
	removeStep,
	renameStep,
	starterWorkflow,
	stepsBefore,
	toStepId,
	toWorkflowName,
	WORKFLOW_STARTERS,
	type Workflow,
} from '../src/lib/workflow-edit'

const parse = (steps: unknown[]): Workflow =>
	AgentWorkflowDefinition.parse({ name: 'report', steps })
const agent = (id: string, needs: string[], prompt = 'Do it') => ({
	id,
	type: 'agent',
	needs,
	prompt,
})
const needsOf = (workflow: Workflow) =>
	Object.fromEntries(workflow.steps.map((step) => [step.id, step.needs]))
const problems = (workflow: Workflow) =>
	(AgentWorkflowDefinition.safeParse(workflow).error?.issues ?? []).map((i) => i.path.join('.'))

const chain = () => parse([agent('a', []), agent('b', ['a']), agent('c', ['b'])])

describe('starters', () => {
	it.each(WORKFLOW_STARTERS)('$id is a graph the schema accepts', ({ id }) => {
		const workflow = starterWorkflow({ starter: id, workflows: [] })
		// A blank step still needs its prompt, and nothing else.
		expect(problems(workflow)).toEqual(id === 'blank' ? ['steps.0.prompt'] : [])
	})

	it('takes a name that is free', () => {
		const first = starterWorkflow({ starter: 'blank', workflows: [] })
		const second = starterWorkflow({ starter: 'blank', workflows: [first] })
		expect([first.name, second.name]).toEqual(['workflow', 'workflow-2'])
	})
})

describe('adding', () => {
	it('runs the new step after the last one, under a free id', () => {
		const once = addStep({ workflow: chain(), type: 'approval' })
		const twice = addStep({ workflow: once, type: 'approval' })
		expect(needsOf(twice)).toMatchObject({ approval: ['c'], approval_2: ['approval'] })
	})

	it('stops at the limits', () => {
		let workflow = chain()
		while (canAddStep(workflow)) workflow = addStep({ workflow, type: 'sleep' })
		expect(workflow.steps).toHaveLength(WORKFLOW_LIMITS.steps)
		expect(problems(workflow)).toEqual([])
		const full = Array.from({ length: WORKFLOW_LIMITS.workflowsPerAgent }, chain)
		expect(canAddWorkflow(full)).toBe(false)
		expect(canAddWorkflow(full.slice(1))).toBe(true)
	})
})

describe('moving', () => {
	it('changes the running order of a plain sequence', () => {
		const moved = moveStep({ workflow: chain(), index: 2, by: -1 })
		expect(needsOf(moved)).toEqual({ a: [], c: ['a'], b: ['c'] })
	})

	it('keeps the graph when steps branch', () => {
		const branched = parse([agent('a', []), agent('b', ['a']), agent('c', ['a'])])
		const moved = moveStep({ workflow: branched, index: 2, by: -1 })
		expect(moved.steps.map((s) => s.id)).toEqual(['a', 'c', 'b'])
		expect(needsOf(moved)).toEqual(needsOf(branched))
	})

	it('does nothing past either end', () => {
		const workflow = chain()
		expect(moveStep({ workflow, index: 0, by: -1 })).toBe(workflow)
		expect(moveStep({ workflow, index: 2, by: 1 })).toBe(workflow)
	})
})

describe('removing', () => {
	it('joins the steps on either side, and leaves templates for validation to flag', () => {
		const workflow = parse([
			agent('a', []),
			agent('b', ['a']),
			agent('c', ['b'], 'Use {{steps.b.text}}'),
		])
		const removed = removeStep({ workflow, index: 1 })
		expect(needsOf(removed)).toEqual({ a: [], c: ['a'] })
		expect(problems(removed)).toEqual(['steps.1.prompt'])
	})

	it('never lists a need twice', () => {
		const workflow = parse([agent('a', []), agent('b', ['a']), agent('c', ['a', 'b'])])
		expect(needsOf(removeStep({ workflow, index: 1 }))).toEqual({ a: [], c: ['a'] })
	})
})

describe('renaming', () => {
	const source = () =>
		parse([
			agent('draft', []),
			{
				...agent('send', ['draft'], '{{input}} {{steps.draft.text}} {{ steps.draft.output.a.b }}'),
				when: { step: 'draft', op: 'contains', value: 'draft' },
			},
			{ id: 'ok', type: 'approval', needs: ['send'], message: 'draft? {{steps.draft.output}}' },
		])

	it('repairs needs, conditions and templates, and no other text', () => {
		const { workflow } = renameStep({ workflow: source(), index: 0, from: 'draft', to: 'outline' })
		expect(workflow.steps).toMatchObject([
			{ id: 'outline' },
			{
				needs: ['outline'],
				when: { step: 'outline', value: 'draft' },
				prompt: '{{input}} {{steps.outline.text}} {{steps.outline.output.a.b}}',
			},
			{ message: 'draft? {{steps.outline.output}}' },
		])
		expect(problems(workflow)).toEqual([])
	})

	it('keeps references while the name is empty or taken on the way to a new one', () => {
		let state = { workflow: source(), referencedAs: 'draft' }
		for (const to of ['', 'send', 'send_']) {
			state = renameStep({
				workflow: state.workflow,
				index: 0,
				from: state.referencedAs,
				to,
			})
		}
		expect(state.referencedAs).toBe('send_')
		expect(needsOf(state.workflow)).toEqual({ send_: [], send: ['send_'], ok: ['send'] })
		expect(problems(state.workflow)).toEqual([])
	})

	it("leaves another step's references alone when both have the same name", () => {
		const taken = renameStep({ workflow: chain(), index: 2, from: 'c', to: 'a' }).workflow
		const { workflow } = renameStep({ workflow: taken, index: 2, from: 'a', to: 'last' })
		expect(needsOf(workflow)).toEqual({ a: [], b: ['a'], last: ['b'] })
	})

	it('turns what people type into ids the schema takes', () => {
		expect([toStepId('Draft it!'), toStepId('2nd-step')]).toEqual(['draft_it', 'nd_step'])
		expect(toWorkflowName('Weekly report')).toBe('weekly-report')
	})
})

describe('order', () => {
	it('knows what ran before a step, and which steps it could wait for', () => {
		const workflow = chain()
		const ids = (steps: { id: string }[]) => steps.map((s) => s.id)
		expect(ids(stepsBefore({ workflow, index: 2 }))).toEqual(['a', 'b'])
		expect(ids(possibleNeeds({ workflow, index: 2 }))).toEqual(['a', 'b'])
		expect(ids(possibleNeeds({ workflow, index: 0 }))).toEqual([])

		// A step may also join a parallel one, but not one that waits for it.
		const branched = parse([
			agent('a', []),
			agent('b', ['a']),
			agent('c', ['a']),
			agent('d', ['b']),
		])
		expect(ids(stepsBefore({ workflow: branched, index: 1 }))).toEqual(['a'])
		expect(ids(possibleNeeds({ workflow: branched, index: 1 }))).toEqual(['a', 'c'])
	})
})

describe('condition values', () => {
	it.each([5, -1.5, true, false, null, '', '5', 'true', 'null', 'yes', '"quoted"', '1e3'])(
		'%j survives being shown and typed back',
		(value) => {
			const text = conditionValueText({ path: 'a', value })
			expect(parseConditionValue({ path: 'a', text })).toBe(value)
		},
	)

	it('is always text when it is compared with a reply', () => {
		expect(parseConditionValue({ path: undefined, text: '5' })).toBe('5')
		expect(conditionValueText({ path: undefined, value: '5' })).toBe('5')
	})
})
