import { describe, expect, it } from 'vitest'
import { ApiError } from '../src/lib/api-client'
import { describeConnectError } from '../src/lib/connect-error'

describe('describeConnectError', () => {
	it('says out of credit for a 402 and links to Usage, with no retry', () => {
		const view = describeConnectError(
			new ApiError('This organization is out of credit.', { status: 402 }),
		)
		expect(view.title).toBe('Out of credit')
		expect(view.description).toContain('out of credit')
		expect(view.action).toBe('usage')
	})

	it('says out of credit for a no_balance refusal without a status', () => {
		const view = describeConnectError(new Error('Out of credits: add credits to keep chatting.'))
		expect(view.title).toBe('Out of credit')
		expect(view.action).toBe('usage')
	})

	it('names a paused agent for a 403 and offers no retry', () => {
		const view = describeConnectError(new ApiError('This agent is paused.', { status: 403 }))
		expect(view.title).toBe('This agent is paused')
		expect(view.action).toBe('none')
	})

	it('names a suspended organization, not a paused agent', () => {
		const view = describeConnectError(
			new ApiError('This organization is suspended.', { status: 403 }),
		)
		expect(view.title).toBe('This organization is suspended')
		expect(view.action).toBe('none')
	})

	it('names a reached daily cap and links to Usage', () => {
		for (const message of [
			"The organization's daily spend cap is reached. It resets at midnight.",
			"This agent's daily spend cap is reached. It resets at midnight.",
		]) {
			const view = describeConnectError(new Error(message))
			expect(view.title).toBe('Daily spend cap reached')
			expect(view.description).toBe(message)
			expect(view.action).toBe('usage')
		}
	})

	it('keeps retry for transient failures', () => {
		expect(describeConnectError(new ApiError('Too many requests.', { status: 429 })).action).toBe(
			'retry',
		)
		expect(describeConnectError(new ApiError('Unavailable.', { status: 503 })).action).toBe('retry')
		expect(describeConnectError(new Error('boom')).action).toBe('retry')
	})

	it('does not retry a missing agent', () => {
		const view = describeConnectError(
			new ApiError('No such agent in this organization.', { status: 404 }),
		)
		expect(view.title).toBe('No such agent')
		expect(view.action).toBe('none')
	})

	it('keeps the raw message as detail only in development', () => {
		const error = new ApiError('This organization is out of credit.', { status: 402 })
		expect(describeConnectError(error).detail).toBeUndefined()
		expect(describeConnectError(error, { dev: true }).detail).toBe(
			'This organization is out of credit.',
		)
	})
})
