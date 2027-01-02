import { SubrequestBudgetError } from '@hare/kit'
import { InvalidToolInputError, JSONParseError, TypeValidationError } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AgentUnavailableError } from '../src/hare-chat-errors'
import { describeToolFailure, NOT_RECORDED } from '../src/tool-failure'
import { OUTCOME_UNKNOWN } from '../src/tool-call-ledger'

const SECRET = 'private words'

describe('describeToolFailure', () => {
	it.each([
		['an MCP error', { isError: true, content: [{ type: 'text', text: SECRET }] }, 'error result'],
		['failed code', { status: 'error', executionId: 'e', error: SECRET }, 'code failed'],
		['text', SECRET, 'threw'],
		['an object', { message: SECRET, name: SECRET }, 'threw'],
	])('gives only the kind and length of %s', (_what, failure, kind) => {
		expect(describeToolFailure('t', failure)).toEqual({ kind, messageLength: SECRET.length })
	})

	it('adds the name and number of a thrown error, unless the name is not a known one', () => {
		const error = Object.assign(new TypeError(SECRET), { code: -32_000 })
		const described = { kind: 'threw', code: -32_000, messageLength: SECRET.length }
		expect(describeToolFailure('t', error)).toEqual({ ...described, error: 'TypeError' })
		for (const name of [SECRET, 'PrivateWords']) {
			error.name = name
			expect(describeToolFailure('t', error)).toEqual(described)
		}
		expect(describeToolFailure('t', undefined)).toEqual({ kind: 'threw', messageLength: 0 })
	})

	it('does not take a tool’s own validation text for the checks’', () => {
		const error = new Error(`Type validation failed: Value: 1.\nError message: ${SECRET}`)
		expect(JSON.stringify(describeToolFailure('t', error))).not.toContain(SECRET)
	})

	it('quotes what Hare wrote', () => {
		for (const failure of [
			new AgentUnavailableError('Out of credits'),
			NOT_RECORDED,
			OUTCOME_UNKNOWN,
			new SubrequestBudgetError({
				used: 5,
				limit: 6,
				reserve: 1,
				requested: 2,
				kind: 'mcp',
				label: SECRET,
				allowReserve: false,
			}),
		]) {
			const described = describeToolFailure('t', failure)
			expect(described).toEqual({ kind: 'refused by Hare', message: expect.any(String) })
			expect(JSON.stringify(described)).not.toContain(SECRET)
		}
	})

	it('quotes the schema checks without the input they refused', () => {
		const schema = z.strictObject({
			n: z.number(),
			own: z.string().refine(() => false, { error: (issue) => `not ${String(issue.input)}` }),
			record: z.record(z.string().max(2), z.number()),
			pick: z.enum(['a', 'b']),
			either: z.union([z.string(), z.number()]),
		})
		const value = {
			n: SECRET,
			own: SECRET,
			record: { [SECRET]: SECRET },
			pick: SECRET,
			either: { [SECRET]: 1 },
			[SECRET]: 1,
		}
		const { error } = schema.safeParse(value)
		const wrapped = new InvalidToolInputError({
			toolName: 't',
			toolInput: JSON.stringify(value),
			cause: new TypeValidationError({ value, cause: error }),
		})
		for (const failure of [error, wrapped]) {
			const described = describeToolFailure('t', failure)
			expect(described).toEqual({
				kind: 'refused input',
				message: expect.stringContaining('expected number, received string'),
			})
			expect(JSON.stringify(described)).not.toContain(SECRET)
		}
	})

	it('does not quote input that is not JSON', () => {
		const error = new InvalidToolInputError({
			toolName: 't',
			toolInput: SECRET,
			cause: new JSONParseError({ text: SECRET, cause: new SyntaxError(SECRET) }),
		})
		expect(describeToolFailure('t', error)).toEqual({
			kind: 'refused input',
			message: 'The input is not valid JSON',
		})
	})

	it('quotes nothing of a call to no tool', () => {
		expect(describeToolFailure(undefined, new Error(SECRET))).toEqual({
			kind: 'unknown tool',
			message: 'No such tool',
		})
	})
})
