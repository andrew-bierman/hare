// An error made outside Hare, and a check that nothing it says reaches the Worker logs.
import { inspect } from 'node:util'
import { expect, vi } from 'vitest'

/** Stands for what a person typed or fetched. One word, so it could also pass for an error's name. */
export const PRIVATE = 'PRIVATE_TEXT'

/** An error that says something private in its message, name, stack and cause, with `code` as its number. */
export function outsideError(code = 418) {
	const error = new Error(`${PRIVATE} in the message`, {
		cause: new Error(`${PRIVATE} in the cause`),
	})
	error.name = PRIVATE
	error.stack = `${PRIVATE} in the stack`
	return Object.assign(error, { code })
}

/** What the log says of `outsideError()`. */
export const OUTSIDE_DESCRIBED = { code: 418, messageLength: outsideError().message.length }

/** Records every console call until `restore()`. */
export function captureLogs() {
	const lines: unknown[][] = []
	const spies = (['debug', 'log', 'info', 'warn', 'error'] as const).map((level) =>
		vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args)),
	)
	return {
		/** The line with this message, after checking that no line says anything private. */
		line(message: string) {
			expect(inspect(lines, { depth: 9 })).not.toContain(PRIVATE)
			const found = lines.find(([first]) => first === message)
			expect(found, `no line says "${message}"`).toBeDefined()
			return found!
		},
		restore: () => {
			for (const spy of spies) spy.mockRestore()
		},
	}
}
