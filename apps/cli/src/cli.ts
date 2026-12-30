import packageJson from '../package.json' with { type: 'json' }
import { login, logout, whoami } from './commands/account'
import { agents, run } from './commands/agents'
import { diff, pull, push } from './commands/definition'
import { call, ops } from './commands/operations'
import { workflow } from './commands/workflow'
import type { Command, Context } from './context'
import { CliError, EXIT, type ExitCode } from './errors'
import { printable } from './output'

const COMMANDS: Record<string, Command> = {
	login,
	logout,
	whoami,
	agents,
	run,
	pull,
	diff,
	push,
	workflow,
	ops,
	call,
}

const overview = () => `Hare from the terminal.

${Object.entries(COMMANDS)
	.map(([name, { summary }]) => `  hare ${name.padEnd(10)}${summary}`)
	.join('\n')}

Every command takes --server URL (or HARE_SERVER) and --help.`

const isHelp = (arg: string | undefined) => arg === '--help' || arg === '-h'

async function dispatch(ctx: Context, argv: readonly string[]) {
	const [name, ...rest] = argv
	if (!name || name === 'help' || isHelp(name)) return ctx.io.out(overview())
	if (name === '--version' || name === '-v') return ctx.io.out(packageJson.version)
	const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
	if (!command) {
		throw new CliError(`There is no command "${name}".`, {
			exitCode: EXIT.usage,
			hint: 'Run `hare --help`.',
		})
	}
	// `hare call <operation> --help` describes the operation, so only a leading --help is the command's own.
	const end = rest.indexOf('--')
	const flags = end === -1 ? rest : rest.slice(0, end)
	if (command === call ? isHelp(rest[0]) : flags.some(isHelp)) return ctx.io.out(command.usage)
	await command.run(ctx, rest)
}

/** Runs one command line and returns its exit code. */
export async function runCli(ctx: Context, argv: readonly string[]): Promise<ExitCode> {
	try {
		await dispatch(ctx, argv)
		return EXIT.ok
	} catch (error) {
		const known = error instanceof CliError ? error : undefined
		const message = error instanceof Error ? error.message : String(error)
		ctx.io.note(printable({ stdoutIsTerminal: true }, `hare: ${message}`))
		if (known?.hint) ctx.io.note(printable({ stdoutIsTerminal: true }, known.hint))
		return known?.exitCode ?? EXIT.failed
	}
}
