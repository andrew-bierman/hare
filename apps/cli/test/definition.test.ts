import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { changes, formatChanges, lineDiff } from '../src/diff'
import { EXIT } from '../src/errors'
import { runWith } from './helpers'

const stored = {
	name: 'Reviewer',
	instructions: 'Be brief.\nBe kind.\nCite lines.',
	tools: { webSearch: true, webFetch: true },
}

async function tempFile(content?: unknown) {
	const dir = await mkdtemp(join(import.meta.dirname, '.definition-'))
	onTestFinished(() => rm(dir, { recursive: true, force: true }))
	const path = join(dir, 'reviewer.json')
	if (content !== undefined) await writeFile(path, JSON.stringify(content))
	return { path, read: async () => JSON.parse(await readFile(path, 'utf8')) as unknown }
}

/** One agent on a server that numbers versions and fills in a default, as Hare does. */
function server(version = 3) {
	let current = { version, definition: stored as Record<string, unknown> }
	return {
		getAgentDefinition: () => ({
			agent: { id: 'agent_1', name: 'Reviewer', versionNumber: current.version },
			definition: current.definition,
		}),
		saveAgentVersion: ({ definition }: Record<string, unknown>) => {
			current = {
				version: current.version + 1,
				definition: { voice: false, ...(definition as Record<string, unknown>) },
			}
			return { versionId: 'agv_1', versionNumber: current.version }
		},
	}
}

const edited = { ...stored, instructions: 'Be brief.\nBe thorough.\nCite lines.' }

describe('changes', () => {
	it('names each setting that differs and ignores key order', () => {
		expect(
			changes({ a: { b: 1, c: [{ x: 1, y: 2 }] } }, { a: { c: [{ y: 2, x: 1 }], b: 2 } }),
		).toEqual([{ path: 'a.b', from: 1, to: 2 }])
		expect(changes({ a: 1 }, { b: null })).toEqual([
			{ path: 'a', from: 1, to: undefined },
			{ path: 'b', from: undefined, to: null },
		])
	})

	it('shows only the lines of a text that changed', () => {
		expect(formatChanges(changes(stored, edited))).toBe('instructions\n- Be kind.\n+ Be thorough.')
		expect(lineDiff(['a', 'b', 'c', 'd'], ['b', 'x', 'c'])).toEqual(['- a', '+ x', '- d'])
	})
})

describe('hare pull', () => {
	it('writes the agent, version and definition, and does not replace a file unasked', async () => {
		const { path, read } = await tempFile()
		const argv = ['pull', 'agent_1', path]
		expect((await runWith({ argv, handlers: server() })).exitCode).toBe(EXIT.ok)
		expect(await read()).toEqual({ agentId: 'agent_1', version: 3, definition: stored })

		const again = await runWith({ argv, handlers: server(4) })
		expect(again.exitCode).toBe(EXIT.failed)
		expect(again.stderr()).toContain('already exists')
		expect(await read()).toMatchObject({ version: 3 })
		await runWith({ argv: [...argv, '--force'], handlers: server(4) })
		expect(await read()).toMatchObject({ version: 4 })
	})
})

describe('hare diff', () => {
	it('prints the changes, and fails only with --check', async () => {
		const { path } = await tempFile({ agentId: 'agent_1', version: 3, definition: edited })
		const shown = await runWith({ argv: ['diff', path], handlers: server() })
		expect(shown.exitCode).toBe(EXIT.ok)
		expect(shown.stdout()).toBe('instructions\n- Be kind.\n+ Be thorough.')
		const checked = await runWith({ argv: ['diff', path, '--check'], handlers: server() })
		expect(checked.exitCode).toBe(EXIT.failed)
	})

	it('explains a file that is not a definition', async () => {
		const { path } = await tempFile(stored)
		const { exitCode, stderr, calls } = await runWith({ argv: ['diff', path] })
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr()).toContain('needs an agentId')
		expect(calls).toEqual([])
	})
})

describe('hare push', () => {
	it('saves against the version it compared, and updates the file to what was stored', async () => {
		const { path, read } = await tempFile({ agentId: 'agent_1', version: 3, definition: edited })
		const { stdout, calls } = await runWith({ argv: ['push', path], handlers: server() })
		expect(stdout()).toBe('Saved version 4.')
		expect(calls.find(({ name }) => name === 'saveAgentVersion')?.args).toEqual({
			orgId: 'org_1',
			agentId: 'agent_1',
			definition: edited,
			expectedVersion: 3,
		})
		expect(await read()).toEqual({
			agentId: 'agent_1',
			version: 4,
			definition: { voice: false, ...edited },
		})
	})

	it('saves nothing when nothing changed', async () => {
		const { path } = await tempFile({ agentId: 'agent_1', version: 3, definition: stored })
		const { stdout, calls } = await runWith({ argv: ['push', path], handlers: server() })
		expect(stdout()).toBe('Already at version 3.')
		expect(calls.map(({ name }) => name)).toEqual(['getAgentDefinition'])
	})

	it('refuses to save over a version the file has not seen, unless forced', async () => {
		const { path } = await tempFile({ agentId: 'agent_1', version: 3, definition: edited })
		const refused = await runWith({ argv: ['push', path], handlers: server(5) })
		expect(refused.exitCode).toBe(EXIT.failed)
		expect(refused.stderr()).toContain('at version 5')
		expect(refused.calls.map(({ name }) => name)).toEqual(['getAgentDefinition'])

		const forced = await runWith({ argv: ['push', path, '--force'], handlers: server(5) })
		expect(forced.stdout()).toBe('Saved version 6.')
		expect(forced.calls[1].args).toMatchObject({ expectedVersion: 5 })
	})
})
