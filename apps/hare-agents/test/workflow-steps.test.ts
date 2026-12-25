import { describe, expect, it } from 'vitest'
import { renderPrompt, workflowSteps } from '../src/workflow-steps'

const agent = (id: string, prompt = 'hi') => ({ type: 'agent', id, prompt })
const messages = (steps: unknown) =>
	workflowSteps.safeParse(steps).error?.issues.map((i) => i.message) ?? []

describe('workflowSteps', () => {
	it('accepts every step type and gives an approval a day by default', () => {
		const steps = workflowSteps.parse([
			agent('draft'),
			{ type: 'sleep', id: 'pause', seconds: 60 },
			{ type: 'approval', id: 'review', message: 'Send it?' },
			agent('send', 'Send {{steps.draft.output}}'),
		])
		expect(steps[2]).toMatchObject({ timeoutSeconds: 86_400 })
	})

	it('refuses an empty list, too many steps, unknown types and unknown keys', () => {
		expect(workflowSteps.safeParse([]).success).toBe(false)
		const many = Array.from({ length: 21 }, (_, i) => agent(`s${i}`))
		expect(workflowSteps.safeParse(many).success).toBe(false)
		expect(workflowSteps.safeParse(many.slice(1)).success).toBe(true)
		expect(workflowSteps.safeParse([{ type: 'shell', id: 'x' }]).success).toBe(false)
		expect(workflowSteps.safeParse([{ ...agent('x'), agentId: 'other' }]).success).toBe(false)
	})

	it.each(['', 'Has Space', 'run:load', 'a.b', '-lead', 'a'.repeat(49)])(
		'refuses the step id %j',
		(id) => expect(workflowSteps.safeParse([agent(id)]).success).toBe(false),
	)

	it.each([0, -1, 1.5, 30 * 86_400 + 1])('refuses a sleep of %d seconds', (seconds) =>
		expect(workflowSteps.safeParse([{ type: 'sleep', id: 'x', seconds }]).success).toBe(false),
	)

	it('refuses a repeated id', () => {
		expect(messages([agent('a'), agent('a')])).toEqual(['Step id "a" is used twice.'])
	})

	it('only lets a prompt use the output of an earlier agent step', () => {
		const uses = (id: string) => `Use {{ steps.${id}.output }}`
		const refused = 'which is not an earlier agent step.'
		for (const steps of [
			[agent('a', uses('a'))],
			[agent('a', uses('b')), agent('b')],
			[{ type: 'sleep', id: 'z', seconds: 1 }, agent('a', uses('z'))],
		])
			expect(messages(steps)).toEqual([expect.stringContaining(refused)])
		expect(messages([agent('a'), agent('b', uses('a'))])).toEqual([])
	})
})

describe('renderPrompt', () => {
	const result = (id: string, output: string) => ({
		id,
		type: 'agent' as const,
		output,
		truncated: false,
		model: null,
		costMicroUsd: 0,
	})

	it('inserts outputs literally, without expanding references or $ patterns inside them', () => {
		const prompt = renderPrompt({
			prompt: '{{steps.a.output}} | {{ steps.b.output }} | {{steps.a.output}}',
			results: [result('a', '{{steps.b.output}}'), result('b', "$& $1 $'")],
		})
		expect(prompt).toBe("{{steps.b.output}} | $& $1 $' | {{steps.b.output}}")
	})

	it('shares the room a prompt has between long outputs, and marks an empty one', () => {
		const long = 'x'.repeat(20_000)
		const refs = '{{steps.a.output}}{{steps.b.output}}'
		const prompt = renderPrompt({ prompt: refs, results: [result('a', long), result('b', long)] })
		expect(prompt.length).toBeGreaterThan(31_000)
		expect(prompt.length).toBeLessThanOrEqual(32_000)
		expect(renderPrompt({ prompt: refs, results: [result('a', ''), result('b', 'y')] })).toBe(
			'(no output)y',
		)
	})
})
