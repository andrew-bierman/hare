/** Exit codes scripts can rely on. */
export const EXIT = { ok: 0, failed: 1, usage: 2, signedOut: 3 } as const
export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** A problem to show as one line, with an optional hint about what to do next. */
export class CliError extends Error {
	readonly exitCode: ExitCode
	readonly hint?: string

	constructor(message: string, options: { exitCode?: ExitCode; hint?: string } = {}) {
		super(message)
		this.name = 'CliError'
		this.exitCode = options.exitCode ?? EXIT.failed
		this.hint = options.hint
	}
}

export const usageError = (message: string, hint?: string) =>
	new CliError(message, { exitCode: EXIT.usage, hint })

export const signedOutError = (message = 'You are not signed in.') =>
	new CliError(message, { exitCode: EXIT.signedOut, hint: 'Run `hare login`.' })
