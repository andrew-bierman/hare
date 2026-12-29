import { WORKFLOW_LIMITS } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { getPath, renderTemplate, truncateText, type StepValues } from '../src/workflows/template'

function render(options: { template: string; input?: string; steps?: Record<string, StepValues> }) {
	return renderTemplate({
		template: options.template,
		scope: { input: options.input ?? '', steps: new Map(Object.entries(options.steps ?? {})) },
	})
}

const output = { items: [{ id: 'first', n: 0, ok: false, none: null }], 'my-key': 'dash' }

describe('renderTemplate', () => {
	it.each([
		['{{input}}', 'hello'],
		['{{ input }}!', 'hello!'],
		['{{steps.a.text}}', 'reply'],
		['{{steps.a.output.items.0.id}}', 'first'],
		['{{steps.a.output.items.0.n}}', '0'],
		['{{steps.a.output.items.0.ok}}', 'false'],
		['{{steps.a.output.items.0.none}}', 'null'],
		['{{steps.a.output.my-key}}', 'dash'],
		['{{steps.a.output.items}}', JSON.stringify(output.items)],
		['{{steps.a.output}}', JSON.stringify(output)],
		['{{input}}{{input}} {{steps.a.text}}', 'hellohello reply'],
	])('should render %s', (template, expected) => {
		expect(render({ template, input: 'hello', steps: { a: { text: 'reply', output } } })).toBe(
			expected,
		)
	})

	it('should insert a string output raw and a null output as nothing', () => {
		const steps = { raw: { text: '', output: 'a "b"' }, none: { text: '', output: null } }
		expect(render({ template: '{{steps.raw.output}}|{{steps.none.output}}|', steps })).toBe(
			'a "b"||',
		)
	})

	it.each([
		'{{steps.gone.text}}',
		'{{steps.gone.output}}',
		'{{steps.a.output.nope}}',
		'{{steps.a.output.items.9.id}}',
		'{{steps.a.output.items.length}}',
		'{{steps.a.output.__proto__}}',
		'{{steps.a.output.constructor}}',
		'{{steps.a.output.constructor.name}}',
		'{{steps.a.output.items.__proto__.constructor}}',
		'{{steps.a.output.items.0.id.length}}',
		'{{steps.constructor.text}}',
	])('should render %s as nothing', (template) => {
		expect(render({ template: `[${template}]`, steps: { a: { text: 'x', output } } })).toBe('[]')
	})

	it('should leave braces that are not a reference alone', () => {
		const template =
			'Use {{name}}, {{}}, {{steps.a.text.x}}, {{steps.a.output.}}, {{steps.a.output.items..0}} and {"a":{"b":1}}'
		expect(render({ template, steps: { a: { text: 'x', output } } })).toBe(template)
	})

	it('should never expand placeholders found in substituted text', () => {
		const steps = {
			evil: { text: '{{steps.secret.text}} {{input}}', output: { a: '{{steps.secret.text}}' } },
			secret: { text: 'SECRET', output: null },
		}
		expect(
			render({
				template: '{{input}} / {{steps.evil.text}} / {{steps.evil.output.a}}',
				input: '{{steps.secret.text}}',
				steps,
			}),
		).toBe('{{steps.secret.text}} / {{steps.secret.text}} {{input}} / {{steps.secret.text}}')
	})

	it('should not assemble a placeholder out of adjacent pieces', () => {
		const steps = { b: { text: 'SECRET', output: null } }
		expect(render({ template: '{{input}}steps.b.text}}', input: '{{', steps })).toBe(
			'{{steps.b.text}}',
		)
	})

	it('should insert replacement patterns literally', () => {
		const input = "$& $1 $$ $` $'"
		expect(render({ template: 'a {{input}} b', input })).toBe(`a ${input} b`)
	})

	it('should cap the prompt, including across many references', () => {
		const input = 'x'.repeat(WORKFLOW_LIMITS.inputChars)
		const text = render({ template: '{{input}}'.repeat(800), input })
		expect(text).toBe('x'.repeat(WORKFLOW_LIMITS.promptChars))
		expect(render({ template: `${input}${input}tail` })).toBe(input + input)
	})

	it('should not split a surrogate pair at the cap', () => {
		const fill = 'x'.repeat(WORKFLOW_LIMITS.promptChars - 1)
		expect(render({ template: '{{input}}', input: `${fill}😀` })).toBe(fill)
		expect(render({ template: '{{input}}', input: `${fill.slice(1)}😀z` })).toBe(
			`${fill.slice(1)}😀`,
		)
	})
})

describe('truncateText', () => {
	it('should keep text at the limit and cut past it', () => {
		expect(truncateText({ text: 'abc', limit: 3 })).toBe('abc')
		expect(truncateText({ text: 'abcd', limit: 3 })).toBe('abc')
		expect(truncateText({ text: 'ab😀', limit: 3 })).toBe('ab')
		expect(truncateText({ text: 'a😀b', limit: 3 })).toBe('a😀')
		expect(truncateText({ text: 'abc', limit: 0 })).toBe('')
		expect(truncateText({ text: 'abcdef', limit: -2 })).toBe('')
	})
})

describe('getPath', () => {
	it('should read an own key that shadows a prototype name', () => {
		const value: unknown = JSON.parse('{"constructor":{"name":"own"},"__proto__":1}')
		expect(getPath({ value, path: 'constructor.name' })).toBe('own')
		expect(getPath({ value, path: '__proto__' })).toBe(1)
	})

	it.each([null, undefined, 'text', 5])('should find nothing inside %s', (value) => {
		expect(getPath({ value, path: '0' })).toBeUndefined()
	})
})
