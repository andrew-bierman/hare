import { describe, expect, it } from 'vitest'
import { CliError } from '../src/errors'
import { flagName, parseArgsObject, parseOperationArgs, requireFields } from '../src/operation-args'
import { operation } from './helpers'

const op = operation('everything', {
	properties: {
		agentId: { type: 'string' },
		paused: { type: 'boolean' },
		limit: { type: 'integer' },
		capUsd: { anyOf: [{ type: 'number' }, { type: 'null' }] },
		role: { type: 'string', enum: ['admin', 'member'] },
		tags: { type: 'array', items: { type: 'string' } },
		sizes: { type: 'array', items: { type: 'number' } },
		definition: { type: 'object' },
		json: { type: 'string' },
	},
	required: ['agentId', 'paused'],
})
const parse = (...argv: string[]) => parseOperationArgs(op, argv).input

describe('operation flags', () => {
	it('names flags in kebab case', () => {
		expect(flagName('agentId')).toBe('agent-id')
		expect(flagName('dailyCapMicroUsd')).toBe('daily-cap-micro-usd')
	})

	it('reads each kind of value by the schema', () => {
		expect(
			parse(
				...['--agent-id', '42', '--limit=5', '--cap-usd', '1.5', '--role', 'admin'],
				...['--tags', 'a', '--tags', 'b', '--sizes', '[1,2]', '--definition', '{"a":1}'],
			),
		).toEqual({
			// A string field keeps text that looks like a number.
			agentId: '42',
			limit: 5,
			capUsd: 1.5,
			role: 'admin',
			tags: ['a', 'b'],
			sizes: [1, 2],
			definition: { a: 1 },
		})
	})

	it('takes booleans as a bare flag, --no-flag and =value', () => {
		expect(parse('--paused')).toEqual({ paused: true })
		expect(parse('--no-paused')).toEqual({ paused: false })
		expect(parse('--paused=false')).toEqual({ paused: false })
	})

	it("accepts a field's own name", () => {
		expect(parse('--agentId', 'x', '--capUsd=2')).toEqual({ agentId: 'x', capUsd: 2 })
	})

	it('clears a nullable field with null, and only that', () => {
		expect(parse('--cap-usd', 'null')).toEqual({ capUsd: null })
		expect(parse('--agent-id', 'null')).toEqual({ agentId: 'null' })
	})

	it("leaves the CLI's own flags alone when a field shares their name", () => {
		const { own, input } = parseOperationArgs(op, ['--json'])
		expect(own.json).toBe(true)
		expect(input).toEqual({})
	})

	it.each([
		[['--limit', 'many'], '--limit takes a number.'],
		[['--limit', ''], '--limit takes a number.'],
		[['--definition', '{oops'], '--definition takes JSON.'],
		[['--nope', '1'], "Unknown option '--nope'"],
		[['stray'], 'Unexpected "stray".'],
	])('refuses %j', (argv, message) => {
		expect(() => parse(...argv)).toThrow(message)
	})

	it('names every missing field by its flag', () => {
		expect(() => requireFields(op, {})).toThrow('everything needs --agent-id, --paused.')
		expect(() => requireFields(op, { agentId: 'x', paused: false })).not.toThrow()
	})

	it('wants an object from --args', () => {
		expect(parseArgsObject('{"a":1}')).toEqual({ a: 1 })
		for (const text of ['[1]', 'null', '"a"', '{']) {
			expect(() => parseArgsObject(text)).toThrow(CliError)
		}
	})
})
