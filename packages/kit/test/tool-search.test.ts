import { type Tool, tool } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createToolSearchTools, rankTools, SEARCH_TOOL_NAMES } from '../src/tool-search'

const registry: Record<string, Tool> = {
	web_search: tool({
		description: 'Search the web for current information',
		inputSchema: z.object({ query: z.string() }),
		execute: async ({ query }) => `results for ${query}`,
		toModelOutput: ({ output }) => ({ type: 'text', value: `trimmed: ${output}` }),
	}),
	web_fetch: tool({
		description: 'Read a web page as Markdown',
		inputSchema: z.object({ url: z.string() }),
		execute: async ({ url }) => ({ url, markdown: '# hi' }),
	}),
	list_reminders: tool({
		description: 'List the reminders that are set',
		inputSchema: z.object({}),
	}),
}

const options = { toolCallId: 'c1', messages: [], context: {} }

function searchTools(catalog = registry) {
	const tools = createToolSearchTools(
		() => catalog,
		(name) => catalog[name],
	)
	const run = (name: (typeof SEARCH_TOOL_NAMES)[number], input: unknown) => {
		const execute = tools[name]?.execute
		if (!execute) throw new Error(`Expected ${name} to have an execute handler`)
		return execute(input as never, options)
	}
	return { tools, run }
}

describe('tool search', () => {
	it('gives the model the same two tools whatever the registry holds', () => {
		expect(Object.keys(searchTools().tools)).toEqual([...SEARCH_TOOL_NAMES])
		expect(Object.keys(searchTools({}).tools)).toEqual([...SEARCH_TOOL_NAMES])
	})

	it('ranks name matches over description matches and ignores stop words', () => {
		expect(rankTools('web', registry).map(([name]) => name)).toEqual(['web_search', 'web_fetch'])
		expect(rankTools('read a page', registry).map(([name]) => name)).toEqual(['web_fetch'])
		expect(rankTools('the and for', registry)).toEqual([])
	})

	it('returns matches with their input schema', async () => {
		const found = (await searchTools().run('search_tools', { query: 'reminders' })) as {
			tools: Array<{ name: string; description?: string; inputSchema: { type?: string } }>
		}
		expect(found.tools).toEqual([
			expect.objectContaining({
				name: 'list_reminders',
				description: 'List the reminders that are set',
				inputSchema: expect.objectContaining({ type: 'object' }),
			}),
		])
	})

	it('runs a found tool with validated input', async () => {
		const { run } = searchTools()
		expect(await run('call_tool', { name: 'web_search', input: { query: 'hare' } })).toBe(
			'results for hare',
		)
		await expect(run('call_tool', { name: 'web_search', input: { query: 1 } })).rejects.toThrow(
			'Invalid input for web_search',
		)
	})

	it('refuses a tool the registry does not hold now, or one without an executor', async () => {
		const { run } = searchTools()
		await expect(run('call_tool', { name: 'run_code', input: {} })).rejects.toThrow(
			'no tool named run_code',
		)
		await expect(run('call_tool', { name: 'list_reminders', input: {} })).rejects.toThrow(
			'cannot run on the server',
		)
	})

	it("shows the model the found tool's own output rendering", async () => {
		const { tools } = searchTools()
		const render = (name: string, output: unknown) =>
			tools.call_tool?.toModelOutput?.({ toolCallId: 'c1', input: { name, input: {} }, output })
		expect(await render('web_search', 'raw')).toEqual({ type: 'text', value: 'trimmed: raw' })
		expect(await render('web_fetch', { url: 'u' })).toEqual({ type: 'json', value: { url: 'u' } })
	})

	it('matches 2-character domain terms like pr and ci while ignoring 2-char stop words', () => {
		const domainCatalog: Record<string, Tool> = {
			...registry,
			tool_github_pr: tool({
				description: 'Create or list a GitHub PR',
				inputSchema: z.object({}),
			}),
			tool_ci_status: tool({
				description: 'Check CI build status',
				inputSchema: z.object({}),
			}),
		}
		expect(rankTools('pr', domainCatalog).map(([name]) => name)).toEqual(['tool_github_pr'])
		expect(rankTools('ci', domainCatalog).map(([name]) => name)).toEqual(['tool_ci_status'])
		expect(rankTools('in to of', domainCatalog)).toEqual([])
	})

	it('passes through running async tool handles without invoking custom toModelOutput', async () => {
		const { tools } = searchTools()
		const handle = { handleId: 'tool_abc', toolCallId: 'c1', status: 'running' }
		const rendered = await tools.call_tool?.toModelOutput?.({
			toolCallId: 'c1',
			input: { name: 'web_search', input: {} },
			output: handle,
		})
		expect(rendered).toEqual({ type: 'json', value: handle })
	})

	it('short-circuits empty/stop-word queries and refreshes cached tokens if a tool is renamed', () => {
		let descriptionReads = 0
		const dynamicTool = {
			get description() {
				descriptionReads += 1
				return 'Deploy workers to production'
			},
			inputSchema: z.object({}),
		} as unknown as Tool
		const catalog: Record<string, Tool> = { deploy_worker: dynamicTool }

		expect(rankTools('the and of', catalog)).toEqual([])
		expect(descriptionReads).toBe(0)

		expect(rankTools('deploy', catalog).map(([name]) => name)).toEqual(['deploy_worker'])
		expect(rankTools('production', { release_service: dynamicTool }).map(([name]) => name)).toEqual(
			['release_service'],
		)
		expect(rankTools('deploy', { release_service: dynamicTool }).map(([name]) => name)).toEqual([
			'release_service',
		])
	})

	it('reuses cached compiled JSON Schemas across repeated search_tools and call_tool calls', async () => {
		const { run } = searchTools()
		const first = (await run('search_tools', { query: 'web' })) as {
			tools: Array<{ name: string; inputSchema: object }>
		}
		const second = (await run('search_tools', { query: 'web' })) as {
			tools: Array<{ name: string; inputSchema: object }>
		}
		expect(first.tools[0]?.inputSchema).toBe(second.tools[0]?.inputSchema)
		expect(await run('call_tool', { name: 'web_search', input: { query: 'cached' } })).toBe(
			'results for cached',
		)
	})
})
