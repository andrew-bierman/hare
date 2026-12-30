import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { runCli } from '../src/cli'
import type { Context } from '../src/context'
import { CredentialStore } from '../src/credentials'
import type { Io } from '../src/io'
import type { HareApi, Operation } from '../src/session'

export const ORIGIN = 'https://hare.test'

/** A credentials folder that goes away with the test. */
export async function tempStore() {
	const dir = await mkdtemp(join(import.meta.dirname, '.config-'))
	onTestFinished(() => rm(dir, { recursive: true, force: true }))
	return new CredentialStore(join(dir, 'hare'))
}

export function fakeIo(options: Partial<Io> & { input?: string } = {}) {
	const { input, ...rest } = options
	const out: string[] = []
	const notes: string[] = []
	const io: Io = {
		env: {},
		interactive: false,
		stdoutIsTerminal: false,
		out: (text) => void out.push(text),
		note: (text) => void notes.push(text),
		readInput: async () => input ?? null,
		confirm: async () => false,
		openBrowser: () => {},
		sleep: async () => {},
		...rest,
	}
	return { io, stdout: () => out.join('\n'), stderr: () => notes.join('\n') }
}

type Handler = (args: Record<string, unknown>) => unknown

/** Runs a command line against operations answered in memory. */
export async function runWith(options: {
	argv: string[]
	operations?: Operation[]
	handlers?: Record<string, Handler>
	io?: Partial<Io> & { input?: string }
}) {
	const { argv, operations = [], handlers = {}, io: ioOptions } = options
	const calls: Array<{ name: string; args: Record<string, unknown> }> = []
	const terminal = fakeIo(ioOptions)
	let closed = 0
	const api: HareApi = {
		origin: ORIGIN,
		organizationId: async () => 'org_1',
		operations: async () => operations,
		call: async <T>(name: string, args: Record<string, unknown> = {}) => {
			calls.push({ name, args })
			const handler = handlers[name]
			if (!handler) throw new Error(`Unexpected call to ${name}`)
			return (await handler(args)) as T
		},
		close: async () => void closed++,
	}
	const ctx: Context = { io: terminal.io, store: await tempStore(), connect: async () => api }
	const exitCode = await runCli(ctx, argv)
	return { exitCode, calls, closed: () => closed, ...terminal }
}

export const operation = (
	name: string,
	inputSchema: Record<string, unknown> = {},
	rest: Partial<Operation> = {},
): Operation => ({
	name,
	description: `${name} summary`,
	inputSchema: { type: 'object', ...inputSchema },
	...rest,
})
