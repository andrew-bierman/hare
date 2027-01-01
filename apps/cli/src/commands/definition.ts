import { readFile, writeFile } from 'node:fs/promises'
import { parseFlags } from '../args'
import { type Command, resolveAgent, withApi } from '../context'
import { changes, formatChanges } from '../diff'
import { CliError, usageError } from '../errors'
import { printable, printJson } from '../output'
import type { HareApi } from '../session'

/** An agent's definition on disk: which agent, and the version the edits start from. */
interface DefinitionFile {
	agentId: string
	version: number
	definition: Record<string, unknown>
}

const serialize = (file: DefinitionFile) => `${JSON.stringify(file, null, 2)}\n`

const fileProblem = (path: string, action: string) => (error: NodeJS.ErrnoException) => {
	throw new CliError(`Could not ${action} ${path}: ${error.code ?? error.message}`)
}

async function readDefinitionFile(path: string): Promise<DefinitionFile> {
	const text = await readFile(path, 'utf8').catch(fileProblem(path, 'read'))
	let file: Partial<DefinitionFile> | null
	try {
		file = JSON.parse(text) as Partial<DefinitionFile> | null
	} catch (error) {
		throw new CliError(`${path} is not valid JSON: ${(error as Error).message}`)
	}
	const { agentId, version, definition } = file ?? {}
	if (
		typeof agentId !== 'string' ||
		!agentId ||
		!Number.isInteger(version) ||
		typeof definition !== 'object' ||
		definition === null ||
		Array.isArray(definition)
	) {
		throw new CliError(`${path} is not a file \`hare pull\` wrote.`, {
			hint: 'It needs an agentId, a version and a definition.',
		})
	}
	return { agentId, version: version as number, definition }
}

async function readAgent(options: {
	api: HareApi
	orgId: string
	agentId: string
}): Promise<DefinitionFile> {
	const { api, orgId, agentId } = options
	const { agent, definition } = await api.call<{
		agent: { id: string; versionNumber: number }
		definition: Record<string, unknown>
	}>('getAgentDefinition', { orgId, agentId })
	return { agentId: agent.id, version: agent.versionNumber, definition }
}

export const pull: Command = {
	summary: "Save an agent's definition as a file",
	usage: `hare pull <agent> [file] [--force] [--org ID]

  <agent>    An agent's name or id.
  [file]     Where to write it. Leave it out to print it.
  --force    Replace the file if it exists.

Edit the file, then use hare diff and hare push.`,
	run: async (ctx, argv) => {
		const { values, positionals } = parseFlags(argv, {
			force: { type: 'boolean' },
			org: { type: 'string' },
		})
		const [agent, path, ...extra] = positionals
		if (!agent || extra.length > 0) {
			throw usageError('Name one agent to pull.', 'hare pull <agent> [file]')
		}
		await withApi(ctx, values.server, async (api) => {
			const orgId = values.org ?? (await api.organizationId())
			const file = await readAgent({
				api,
				orgId,
				agentId: await resolveAgent({ api, orgId, agent }),
			})
			if (!path) return printJson(ctx.io, file)
			await writeFile(path, serialize(file), { flag: values.force ? 'w' : 'wx' }).catch(
				(error: NodeJS.ErrnoException) => {
					if (error.code !== 'EEXIST') return fileProblem(path, 'write')(error)
					throw new CliError(`${path} already exists.`, {
						hint: 'Pass --force to replace it, which loses edits you have not pushed.',
					})
				},
			)
			ctx.io.note(`Wrote version ${file.version} to ${path}.`)
		})
	},
}

export const diff: Command = {
	summary: 'Show what pushing a definition file would change',
	usage: `hare diff <file> [--check] [--org ID] [--json]

  --check    Fail if the file and the agent differ.`,
	run: async (ctx, argv) => {
		const { values, positionals } = parseFlags(argv, {
			check: { type: 'boolean' },
			org: { type: 'string' },
		})
		const [path, ...extra] = positionals
		if (!path || extra.length > 0) throw usageError('Name one file.', 'hare diff <file>')
		const file = await readDefinitionFile(path)
		await withApi(ctx, values.server, async (api) => {
			const orgId = values.org ?? (await api.organizationId())
			const current = await readAgent({ api, orgId, agentId: file.agentId })
			const found = changes(current.definition, file.definition)
			if (values.json) printJson(ctx.io, found)
			else if (found.length > 0) ctx.io.out(printable(ctx.io, formatChanges(found)))
			else ctx.io.note(`${path} matches version ${current.version}.`)
			if (current.version !== file.version) {
				ctx.io.note(
					`${path} is from version ${file.version}; the agent is at version ${current.version}.`,
				)
			}
			if (values.check && found.length > 0) {
				throw new CliError(`${path} differs from version ${current.version}.`)
			}
		})
	},
}

export const push: Command = {
	summary: "Save a definition file as an agent's new version",
	usage: `hare push <file> [--force] [--org ID] [--json]

  --force    Save over versions newer than the one the file is from.

The file is updated to the saved version. A file that changes nothing is not saved.`,
	run: async (ctx, argv) => {
		const { values, positionals } = parseFlags(argv, {
			force: { type: 'boolean' },
			org: { type: 'string' },
		})
		const [path, ...extra] = positionals
		if (!path || extra.length > 0) throw usageError('Name one file.', 'hare push <file>')
		const file = await readDefinitionFile(path)
		await withApi(ctx, values.server, async (api) => {
			const orgId = values.org ?? (await api.organizationId())
			const { agentId, definition } = file
			const current = await readAgent({ api, orgId, agentId })
			const found = changes(current.definition, definition)
			const report = (version: number, saved: boolean) => {
				if (values.json) printJson(ctx.io, { agentId, version, saved, changes: found })
				else ctx.io.out(saved ? `Saved version ${version}.` : `Already at version ${version}.`)
			}
			if (found.length === 0) {
				if (file.version !== current.version) await writeDefinition(path, current)
				return report(current.version, false)
			}
			if (current.version !== file.version && !values.force) {
				throw new CliError(
					`The agent is at version ${current.version}, but ${path} is from version ${file.version}.`,
					{
						hint: `See \`hare diff ${path}\`, then pull again, or pass --force to save over the newer version.`,
					},
				)
			}
			ctx.io.note(printable({ stdoutIsTerminal: true }, formatChanges(found)))
			// Even with --force this names the version just compared, so a save made since is not lost.
			const { versionNumber } = await api.call<{ versionNumber: number }>('saveAgentVersion', {
				orgId,
				agentId,
				definition,
				expectedVersion: current.version,
			})
			report(versionNumber, true)
			// The server fills in defaults, so the file takes what it stored, unless someone has saved since.
			const stored = await readAgent({ api, orgId, agentId })
			await writeDefinition(
				path,
				stored.version === versionNumber ? stored : { ...file, version: versionNumber },
			)
		})
	},
}

/** The save already happened, so a file that cannot be written is worth a hint and not a retry. */
async function writeDefinition(path: string, file: DefinitionFile) {
	await writeFile(path, serialize(file)).catch(fileProblem(path, 'update'))
}
