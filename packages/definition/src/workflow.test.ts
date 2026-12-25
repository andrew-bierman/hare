import { describe, expect, it } from 'vitest'
import {
	AgentDefinitionV1,
	AgentWorkflowDefinition,
	capabilitiesOf,
	LIVE_CAPABILITIES,
	parseDefinition,
	resolve,
	WORKFLOW_LIMITS,
	workflowTemplateRefs,
} from './index'

type Step = Record<string, unknown>

const agent = (id: string, extra: Step = {}): Step => ({
	id,
	type: 'agent',
	prompt: 'Work.',
	...extra,
})

/** Each problem as `path: message`, as a save reports it. */
function problems(...steps: Step[]): string[] {
	const parsed = AgentWorkflowDefinition.safeParse({ name: 'flow', steps })
	if (parsed.success) return []
	return parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
}

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
}

describe('workflowTemplateRefs', () => {
	it('reads every placeholder with its position', () => {
		const text =
			'Q: {{input}} A: {{ steps.a.text }} {{steps.b_1.output}} {{steps.b.output.items.0.id}}'
		const refs = workflowTemplateRefs(text)
		expect(refs.map(({ start, end, ...ref }) => [text.slice(start, end), ref])).toEqual([
			['{{input}}', { kind: 'input' }],
			['{{ steps.a.text }}', { kind: 'text', stepId: 'a' }],
			['{{steps.b_1.output}}', { kind: 'output', stepId: 'b_1', path: null }],
			['{{steps.b.output.items.0.id}}', { kind: 'output', stepId: 'b', path: 'items.0.id' }],
		])
	})

	it.each([
		'{{}}',
		'{{ }}',
		'{{inputs}}',
		'{{input.name}}',
		'{{steps}}',
		'{{steps.a}}',
		'{{steps.a.error}}',
		'{{steps.a.text.length}}',
		'{{steps.A.text}}',
		'{{steps.a.output.}}',
		'{{steps.a.output.x..y}}',
		'{{steps.a.outputs}}',
		'{{steps.a.output.x y}}',
		'{{input} and {{steps.a.text}}',
	])('marks %s invalid', (text) => {
		expect(workflowTemplateRefs(text).map((ref) => ref.kind)).toEqual(['invalid'])
	})

	it('leaves text with no closed placeholder alone', () => {
		expect(workflowTemplateRefs('{"a":{"b":1}} {{ open')).toEqual([])
		expect(workflowTemplateRefs('')).toEqual([])
	})
})

describe('workflow graph', () => {
	it('accepts parallel branches, transitive references, conditions and a join', () => {
		expect(
			problems(
				agent('triage', { prompt: 'Sort {{input}}' }),
				agent('yes', {
					needs: ['triage'],
					when: { step: 'triage', path: 'ok', op: 'equals', value: true },
				}),
				agent('no', {
					needs: ['triage'],
					when: { step: 'triage', op: 'contains', value: 'no' },
				}),
				{ id: 'pause', type: 'sleep', needs: ['yes', 'no'], join: 'any', minutes: 5 },
				{
					id: 'review',
					type: 'approval',
					needs: ['pause'],
					message: 'Send {{steps.triage.output.items.0.id}}?',
				},
				agent('send', { needs: ['review'], prompt: '{{steps.yes.text}} {{steps.triage.output}}' }),
			),
		).toEqual([])
	})

	it('accepts steps listed before the steps they need', () => {
		expect(problems(agent('b', { needs: ['a'], prompt: '{{steps.a.text}}' }), agent('a'))).toEqual(
			[],
		)
	})

	it('reports duplicate ids at the duplicate', () => {
		expect(problems(agent('a'), agent('b'), agent('a'))).toEqual([
			'steps.2.id: Duplicate step id "a"',
		])
	})

	it('reports unknown, self and duplicate needs at the entry', () => {
		expect(problems(agent('a'), agent('b', { needs: ['a', 'gone', 'b', 'a'] }))).toEqual([
			'steps.1.needs.1: No step has the id "gone"',
			'steps.1.needs.2: A step cannot need itself',
			'steps.1.needs.3: "a" is listed twice',
		])
	})

	it('names the steps in a cycle and leaves the steps outside it out', () => {
		expect(
			problems(
				agent('start', { needs: ['a'] }),
				agent('a', { needs: ['c'] }),
				agent('b', { needs: ['a'] }),
				agent('c', { needs: ['b'] }),
			),
		).toEqual(['steps.2.needs.0: Steps need each other in a loop: a → c → b → a'])
	})

	it('reports each separate cycle', () => {
		expect(
			problems(
				agent('a', { needs: ['b'] }),
				agent('b', { needs: ['a'] }),
				agent('c', { needs: ['d'] }),
				agent('d', { needs: ['c'] }),
			),
		).toHaveLength(2)
	})

	it('requires a condition to read an upstream step', () => {
		const when = (step: string) => ({ when: { step, op: 'exists' } })
		expect(
			problems(agent('a'), agent('b', when('a')), agent('c', when('gone')), agent('d', when('d'))),
		).toEqual([
			`steps.1.when.step: "a" may not have run yet: add it to this step's needs, directly or through another step`,
			'steps.2.when.step: No step has the id "gone"',
			'steps.3.when.step: A step cannot use its own result',
		])
	})

	it('requires a value for every condition but exists', () => {
		const withOp = (when: Step) =>
			problems(agent('a'), agent('b', { needs: ['a'], when: { step: 'a', ...when } }))
		for (const op of ['equals', 'not_equals', 'contains'])
			expect(withOp({ op })).toEqual([`steps.1.when.value: "${op}" needs a value to compare with`])
		expect(withOp({ op: 'exists' })).toEqual([])
		for (const value of [null, false, 0, '']) expect(withOp({ op: 'equals', value })).toEqual([])
	})

	it('requires template references to be upstream, in prompts and approval messages', () => {
		expect(
			problems(
				agent('a'),
				agent('b', { prompt: '{{steps.a.text}}' }),
				{ id: 'c', type: 'approval', message: '{{steps.gone.output.x}}' },
				agent('d', { prompt: '{{steps.d.text}}' }),
			).map((problem) => problem.split(':')[0]),
		).toEqual(['steps.1.prompt', 'steps.2.message', 'steps.3.prompt'])
	})

	it('reports a malformed template at its field', () => {
		const [problem, ...rest] = problems(agent('a', { prompt: 'Use {{ user.name }}' }))
		expect(problem).toMatch(/^steps\.0\.prompt: Unknown template \{\{ user\.name \}\}/)
		expect(rest).toEqual([])
	})

	it('stays fast and bounded on hostile input', () => {
		const max = WORKFLOW_LIMITS.steps
		const ids = Array.from({ length: max }, (_, i) => `s${i}`)
		const dense = ids.map((id, i) => agent(id, { needs: ids.slice(0, i) }))
		const cyclic = ids.map((id) => agent(id, { needs: ids, prompt: '{{x}}'.repeat(1_600) }))
		const started = performance.now()
		expect(problems(...dense)).toEqual([])
		expect(problems(...cyclic).length).toBeLessThan(max * max * 2)
		expect(problems(agent('a', { prompt: '{'.repeat(1_000_000) }))).toHaveLength(1)
		expect(problems(...Array.from({ length: 5_000 }, () => agent('a')))).toHaveLength(1)
		expect(problems(agent('a', { needs: Array.from({ length: 50_000 }, () => 'a') }))).toHaveLength(
			1,
		)
		for (const id of ['__proto__', 'constructor'])
			expect(problems(agent('a', { needs: [id] })).length).toBeGreaterThan(0)
		expect(performance.now() - started).toBeLessThan(5_000)
	})
})

describe('workflows in a definition', () => {
	const flow = (name: string) => ({ name, steps: [agent('a')] })

	it('defaults to none, so definitions stored before workflows still parse', () => {
		expect(parseDefinition(minimal).workflows).toEqual([])
	})

	it('reports a duplicate workflow name at the duplicate', () => {
		const parsed = AgentDefinitionV1.safeParse({
			...minimal,
			workflows: [flow('x'), flow('y'), flow('x')],
		})
		expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['workflows', 2, 'name']])
	})

	it('reports a step problem with its full path', () => {
		const parsed = AgentDefinitionV1.safeParse({
			...minimal,
			workflows: [flow('x'), { name: 'y', steps: [agent('a', { needs: ['b'] })] }],
		})
		expect(parsed.error?.issues[0]?.path).toEqual(['workflows', 1, 'steps', 0, 'needs', 0])
	})

	it('survives a re-parse and a template override', () => {
		const def = parseDefinition({ ...minimal, workflows: [flow('x')] })
		expect(parseDefinition(def)).toEqual(def)
		const template = { id: 't', version: 1, requires: [], definition: def, locked: [] }
		expect(resolve(template, { name: 'B' }).workflows).toEqual(def.workflows)
	})

	it('is a live capability, used only by a definition with workflows', () => {
		expect(LIVE_CAPABILITIES.has('workflows')).toBe(true)
		expect(capabilitiesOf(parseDefinition(minimal)).has('workflows')).toBe(false)
		const def = parseDefinition({ ...minimal, workflows: [flow('x')] })
		expect(capabilitiesOf(def).has('workflows')).toBe(true)
	})
})
