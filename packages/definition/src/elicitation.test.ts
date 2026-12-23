import { describe, expect, it } from 'vitest'
import { elicitationCapability, elicitationContent, parseElicitation } from './elicitation'

const form = (properties: Record<string, unknown>, required: string[] = []) =>
	parseElicitation({
		message: 'Fill this in',
		requestedSchema: { type: 'object', properties, required },
	})

function fieldsOf(properties: Record<string, unknown>, required: string[] = []) {
	const parsed = form(properties, required)
	if (parsed?.mode !== 'form') throw new Error('Expected a form')
	return parsed.fields
}

describe('elicitationCapability', () => {
	it('advertises exactly the modes the setting allows', () => {
		expect(elicitationCapability('off')).toBeUndefined()
		expect(elicitationCapability('form')).toEqual({ form: {} })
		expect(elicitationCapability('url')).toEqual({ url: {} })
		expect(elicitationCapability('all')).toEqual({ form: {}, url: {} })
	})
})

describe('parseElicitation', () => {
	it('reads every primitive field kind', () => {
		const fields = fieldsOf(
			{
				email: { type: 'string', format: 'email' },
				size: { type: 'string', enum: ['s', 'm'], enumNames: ['Small', 'Medium'] },
				tone: { type: 'string', oneOf: [{ const: 'f', title: 'Formal' }] },
				count: { type: 'integer', minimum: 1 },
				sure: { type: 'boolean', default: false },
				tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
				more: { type: 'array', items: { anyOf: [{ const: 'c', title: 'C' }] } },
			},
			['email'],
		)
		expect(fields.map((f) => f.type)).toEqual([
			'text',
			'select',
			'select',
			'integer',
			'boolean',
			'multiselect',
			'multiselect',
		])
		expect(fields[0]).toMatchObject({ required: true, format: 'email', label: 'email' })
		expect(fields[1]).toMatchObject({ options: [{ value: 's', label: 'Small' }, {}] })
	})

	it('refuses what hare cannot show safely', () => {
		expect(parseElicitation({ mode: 'url', message: 'm', url: 'http://a.test' })).toBeNull()
		expect(parseElicitation({ mode: 'url', message: 'm', url: 'javascript:alert(1)' })).toBeNull()
		expect(form({ nested: { type: 'object' } })).toBeNull()
		expect(
			form(
				Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, { type: 'boolean' }])),
			),
		).toBeNull()
		expect(parseElicitation(undefined)).toBeNull()
		expect(form({ constructor: { type: 'string' } })).toBeNull()
		expect(form(JSON.parse('{"__proto__":{"type":"string"}}'))).toBeNull()
	})
})

describe('defaults', () => {
	it('drops one its own field would refuse', () => {
		const fields = fieldsOf({
			tags: { type: 'array', items: { type: 'string', enum: ['a'] }, default: ['zzz'] },
			day: { type: 'string', format: 'date', default: 'soon' },
			size: { type: 'string', enum: ['s'], default: 's' },
		})
		expect(fields.map((f) => f.default)).toEqual([undefined, undefined, 's'])
	})
})

describe('elicitationContent', () => {
	const fields = fieldsOf(
		{
			email: { type: 'string', format: 'email', title: 'Email' },
			count: { type: 'integer', maximum: 5 },
			size: { type: 'string', enum: ['s', 'm'] },
			tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, minItems: 1 },
		},
		['email'],
	)

	it('accepts an answer that fits, leaving out what is optional', () => {
		expect(elicitationContent(fields, { email: 'a@b.co', size: 'm', tags: ['a'] })).toEqual({
			ok: true,
			content: { email: 'a@b.co', size: 'm', tags: ['a'] },
		})
	})

	it.each([
		{},
		{ email: 'nope' },
		{ email: 'a@b.co', count: 6 },
		{ email: 'a@b.co', count: 1.5 },
		{ email: 'a@b.co', size: 'xl' },
		{ email: 'a@b.co', tags: [] },
		{ email: 'a@b.co', extra: true },
	])('refuses %j', (values) => {
		expect(elicitationContent(fields, values).ok).toBe(false)
	})
})
