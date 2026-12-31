import { readFile } from 'node:fs/promises'
import { parseFlags } from '../args'
import { type Command, withApi } from '../context'
import { CliError, usageError } from '../errors'
import type { Io } from '../io'
import {
	operationFields,
	parseArgsObject,
	parseOperationArgs,
	requireFields,
} from '../operation-args'
import { printJson, printTable } from '../output'
import type { Operation } from '../session'

export const ops: Command = {
	summary: 'List every operation `hare call` can run',
	usage: `hare ops [words…] [--json]

  [words…]   Show only operations whose name or summary has all of these words.`,
	run: async (ctx, argv) => {
		const { values, positionals } = parseFlags(argv, {})
		const words = positionals.map((word) => word.toLowerCase())
		await withApi(ctx, values.server, async (api) => {
			const found = (await api.operations()).filter(({ name, description }) => {
				const text = `${name} ${description ?? ''}`.toLowerCase()
				return words.every((word) => text.includes(word))
			})
			if (values.json) return printJson(ctx.io, found)
			if (found.length === 0) return ctx.io.note('No operation matches.')
			printTable(
				ctx.io,
				['OPERATION', 'ACCESS', 'SUMMARY'],
				found.map((op) => [op.name, access(op), op.description ?? '']),
			)
		})
	},
}

function access({ annotations }: Operation) {
	if (annotations?.readOnlyHint) return 'read'
	return annotations?.destructiveHint ? 'destructive' : 'write'
}

/** The operation as named, or the closest thing to a correction. */
function findOperation(operations: readonly Operation[], name: string) {
	const lower = name.toLowerCase()
	const compact = lower.replaceAll('-', '')
	let normalizedMatch: Operation | undefined
	const close: string[] = []
	for (const op of operations) {
		if (op.name === name) return op
		const opLower = op.name.toLowerCase()
		if (!normalizedMatch && opLower === compact) normalizedMatch = op
		if (close.length < 5 && opLower.includes(lower)) close.push(op.name)
	}
	if (normalizedMatch) return normalizedMatch
	throw usageError(
		`There is no operation "${name}".`,
		close.length > 0 ? `Did you mean ${close.join(', ')}?` : 'Run `hare ops` to list them.',
	)
}

/** `--args` takes JSON, `@file` or `-`. */
async function readArgs(io: Io, value: string) {
	if (value === '-') return parseArgsObject((await io.readInput()) ?? '')
	if (!value.startsWith('@')) return parseArgsObject(value)
	const path = value.slice(1)
	const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
		throw new CliError(`Could not read ${path}: ${error.code ?? error.message}`)
	})
	return parseArgsObject(text)
}

function printOperation(io: Io, operation: Operation) {
	io.out(`${operation.name} (${access(operation)})\n${operation.description ?? ''}`)
	const fields = operationFields(operation)
	if (fields.length === 0) return io.out('\nTakes no input.')
	io.out('')
	printTable(
		io,
		['FLAG', 'VALUE', 'REQUIRED', 'DESCRIPTION'],
		fields.map((field) => [
			`--${field.flag}`,
			field.hint,
			field.name === 'orgId' ? 'defaults to yours' : field.required ? 'yes' : '',
			field.description,
		]),
	)
}

export const call: Command = {
	summary: 'Run any operation by name and print its result as JSON',
	usage: `hare call <operation> [--field value…] [--args JSON|@file|-] [--org ID] [--yes]

  --field value   A field of the operation's input, such as --agent-id. Repeat it for a list.
  --args          The whole input as JSON. Flags are added on top.
  --yes, -y       Do not ask before a destructive operation.

hare ops lists the operations, and hare call <operation> --help shows one's fields.`,
	run: async (ctx, argv) => {
		const [name, ...rest] = argv
		if (!name || name.startsWith('-')) {
			throw usageError('Name an operation first.', 'hare call <operation> [--field value…]')
		}
		// The fields are only known once the server has listed them, and so is which server to ask.
		await withApi(ctx, serverFlag(rest), async (api) => {
			const operation = findOperation(await api.operations(), name)
			const fields = operationFields(operation)
			const { own, input: flags } = parseOperationArgs(operation, rest, fields)
			if (own.help) return printOperation(ctx.io, operation)
			const input: Record<string, unknown> = {
				...(own.args === undefined ? {} : await readArgs(ctx.io, own.args)),
				...flags,
			}
			const takesOrg = fields.some((field) => field.name === 'orgId')
			if (takesOrg) input.orgId ??= own.org ?? (await api.organizationId())
			requireFields(operation, input, fields)
			if (operation.annotations?.destructiveHint && !own.yes) {
				if (!ctx.io.interactive) {
					throw usageError(`${operation.name} is destructive. Pass --yes to run it.`)
				}
				if (!(await ctx.io.confirm(`${operation.name} is destructive. Run it?`))) {
					throw new CliError('Nothing was changed.')
				}
			}
			printJson(ctx.io, await api.call(operation.name, input, { timeoutMs: 600_000 }))
		})
	},
}

function serverFlag(argv: readonly string[]) {
	const index = argv.findIndex((arg) => arg === '--server' || arg.startsWith('--server='))
	if (index === -1) return undefined
	return argv[index] === '--server' ? argv[index + 1] : argv[index].slice('--server='.length)
}
