// Which D1 failures are worth a second try, and what of an error is safe to log.
import { describe, expect, it } from 'vitest'
import { describeError, isTransientDbError, retryTransient } from '../src'

const failedQuery = (reason: string) =>
	new Error('Failed query: select "id" from "user" where "id" = ?\nparams: user-secret-id', {
		cause: new Error(reason),
	})

describe('isTransientDbError', () => {
	it.each([
		'D1_ERROR: Network connection lost.',
		'D1_ERROR: Internal error in D1 DB storage caused object to be reset.',
		'D1_ERROR: D1 DB reset because its code was updated.',
		'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
		'D1_ERROR: D1 DB storage operation exceeded timeout which caused object to be reset.',
	])('finds "%s" under the query error that wraps it', (reason) => {
		expect(isTransientDbError(failedQuery(reason))).toBe(true)
		expect(isTransientDbError(new Error(reason))).toBe(true)
	})

	it('leaves a constraint failure, a plain error and a non-error alone', () => {
		expect(isTransientDbError(failedQuery('D1_ERROR: UNIQUE constraint failed: user.email'))).toBe(
			false,
		)
		expect(isTransientDbError(new Error('boom'))).toBe(false)
		expect(isTransientDbError(undefined)).toBe(false)
	})
})

describe('describeError', () => {
	it('lists the error and its causes without the bound values', () => {
		const described = describeError(failedQuery('D1_ERROR: Network connection lost.'))
		expect(described).toEqual([
			{ name: 'Error', message: 'Failed query: select "id" from "user" where "id" = ?' },
			{ name: 'Error', message: 'D1_ERROR: Network connection lost.' },
		])
		expect(JSON.stringify(described)).not.toContain('user-secret-id')
	})
})

describe('retryTransient', () => {
	it('tries again after a transient failure and returns the result', async () => {
		let calls = 0
		const result = await retryTransient(
			async () => {
				calls++
				if (calls < 3) throw failedQuery('D1_ERROR: Network connection lost.')
				return 'row'
			},
			{ baseDelayMs: 1 },
		)
		expect(result).toBe('row')
		expect(calls).toBe(3)
	})

	it('gives up after its retries and rethrows the last failure', async () => {
		let calls = 0
		await expect(
			retryTransient(
				async () => {
					calls++
					throw failedQuery('D1_ERROR: D1 DB is overloaded. Too many requests queued.')
				},
				{ retries: 2, baseDelayMs: 1 },
			),
		).rejects.toThrow('Failed query')
		expect(calls).toBe(3)
	})

	it('does not repeat a failure that would fail the same way again', async () => {
		let calls = 0
		await expect(
			retryTransient(async () => {
				calls++
				throw failedQuery('D1_ERROR: UNIQUE constraint failed: user.email')
			}),
		).rejects.toThrow('Failed query')
		expect(calls).toBe(1)
	})
})
