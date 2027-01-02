import { describe, expect, it, vi } from 'vitest'
import { quietCodemodeLog } from '../src/codemode-log'

const logged = () => {
	const log = vi.fn()
	const target = { error: log }
	quietCodemodeLog(target)
	return { log, target }
}

describe('quietCodemodeLog', () => {
	it('logs only the error’s name for codemode’s failed-call line', () => {
		const { log, target } = logged()
		const error = new TypeError('PRIVATE_TEXT')
		target.error('codemode: tools.PRIVATE_METHOD failed (execution exec_1)', error)
		expect(log.mock.calls).toEqual([['codemode: a call from sandboxed code failed (TypeError)']])
	})

	it('does not trust a name that is not one word, or a thing that is not an Error', () => {
		const { log, target } = logged()
		const named = Object.assign(new Error('x'), { name: 'PRIVATE TEXT' })
		target.error('codemode: tools.a failed', named)
		target.error('codemode: tools.a failed', { name: 'PRIVATE_TEXT', message: 'PRIVATE_TEXT' })
		expect(log.mock.calls).toEqual([
			['codemode: a call from sandboxed code failed (Error)'],
			['codemode: a call from sandboxed code failed (Error)'],
		])
	})

	it('passes every other call through unchanged', () => {
		const { log, target } = logged()
		const error = new Error('the whole message')
		const calls: unknown[][] = [
			['Destroying an agent instance failed', error],
			['a line about codemode: not at the start', error],
			[error, 'codemode: '],
			[{ message: 'an object first' }],
			[],
		]
		for (const args of calls) target.error(...args)
		expect(log.mock.calls).toEqual(calls)
		expect(log.mock.calls[0]?.[1]).toBe(error)
	})
})
