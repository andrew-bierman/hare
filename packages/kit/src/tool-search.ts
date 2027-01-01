/**
 * Tool search: the model gets two fixed tools, `search_tools` and `call_tool`,
 * in place of the whole tool registry. Their definitions never change, so the
 * model's tool list stays the same every turn (providers cache the start of
 * each request, tool definitions first); what they reach is decided per turn
 * by the registry the caller passes. Ported from Tern `src/agent/tools.ts`.
 */
import { asSchema, type Tool, type ToolSet, tool } from 'ai'
import { z } from 'zod'

/** The two tools the model gets in place of the catalog. */
export const SEARCH_TOOL_NAMES = ['search_tools', 'call_tool'] as const

const MAX_RESULTS = 5

const SEARCH_TOOLS_INPUT_SCHEMA = z.object({
	query: z.string().describe('What you want to do, in a few words'),
})

const CALL_TOOL_INPUT_SCHEMA = z.object({
	name: z.string().describe("The tool's name, from search_tools"),
	input: z.record(z.string(), z.unknown()).describe("The tool's input, matching its input schema"),
})

type CompiledSchema = ReturnType<typeof asSchema>

const toolSchemaCache = new WeakMap<
	Tool,
	{
		rawSchema: unknown
		compiled: CompiledSchema
		jsonSchema?: Promise<CompiledSchema['jsonSchema']>
	}
>()

function cachedToolSchema(found: Tool) {
	const existing = toolSchemaCache.get(found)
	if (existing && existing.rawSchema === found.inputSchema) return existing
	const entry: {
		rawSchema: unknown
		compiled: CompiledSchema
		jsonSchema?: Promise<CompiledSchema['jsonSchema']>
	} = {
		rawSchema: found.inputSchema,
		compiled: asSchema(found.inputSchema),
	}
	toolSchemaCache.set(found, entry)
	return entry
}

function cachedToolJsonSchema(found: Tool) {
	const entry = cachedToolSchema(found)
	if (!entry.jsonSchema) {
		entry.jsonSchema = Promise.resolve(entry.compiled.jsonSchema)
	}
	return entry.jsonSchema
}

/**
 * `search_tools` and `call_tool` over the catalog `catalog()` returns when
 * they run. Their definitions never change, so the model's tool list does not
 * either. `call_tool` shows the model what the found tool itself would have:
 * its own `toModelOutput` (web search and fetch trim for the model) applies,
 * looked up through `renderer`.
 */
export function createToolSearchTools(
	catalog: () => Record<string, Tool>,
	renderer: (name: string) => Tool | undefined,
): ToolSet {
	return {
		search_tools: tool({
			description:
				"Search the tools you can use now: web search and fetch, reminders, the user's connected apps (MCP servers), and any others this agent has turned on. " +
				'Returns up to five matches with their input schema; run one with call_tool. ' +
				'Tools stay fixed during a turn, so do not re-search a schema you already fetched in the current turn unless a call failed or you need a new capability; between user messages they can change, so search again on a new message.',
			inputSchema: SEARCH_TOOLS_INPUT_SCHEMA,
			execute: async ({ query }) => ({
				tools: await Promise.all(
					rankTools(query, catalog()).map(async ([name, found]) => ({
						name,
						description: descriptionOf(found),
						inputSchema: await cachedToolJsonSchema(found),
					})),
				),
			}),
		}),
		call_tool: tool({
			description:
				'Run a tool that search_tools returned. Pass its exact name and an input that matches its input schema.',
			inputSchema: CALL_TOOL_INPUT_SCHEMA,
			needsApproval: async ({ name, input }, options) => {
				const found = catalog()[name]
				if (!found) return false
				if (typeof found.needsApproval === 'function') {
					return Boolean(await found.needsApproval(input as never, options))
				}
				return Boolean(found.needsApproval)
			},
			execute: async ({ name, input }, options) => {
				const found = catalog()[name]
				if (!found) {
					throw new Error(`There is no tool named ${name} now. Use search_tools to find one.`)
				}
				const schema = cachedToolSchema(found).compiled
				const parsed = schema.validate
					? await schema.validate(input)
					: { success: true as const, value: input }
				if (!parsed.success) {
					throw new Error(`Invalid input for ${name}: ${parsed.error.message}`)
				}
				if (!found.execute) throw new Error(`${name} cannot run on the server.`)
				return found.execute(parsed.value, options)
			},
			toModelOutput: async ({ toolCallId, input, output }) => {
				if (isRunningAsyncToolHandle(output)) {
					return { type: 'json', value: output as never }
				}
				const own = renderer(input.name)?.toModelOutput
				if (own) return own({ toolCallId, input: input.input as never, output: output as never })
				return typeof output === 'string'
					? { type: 'text', value: output }
					: { type: 'json', value: (output ?? null) as never }
			},
		}),
	}
}

function descriptionOf(found: Tool): string | undefined {
	return typeof found.description === 'string' ? found.description : undefined
}

const toolTokenCache = new WeakMap<
	Tool,
	{ name: string; description: string; nameWords: string[]; descriptionWords: string[] }
>()

function cachedToolWords(
	name: string,
	entry: Tool,
): { nameWords: string[]; descriptionWords: string[] } {
	const description = descriptionOf(entry) ?? ''
	const cached = toolTokenCache.get(entry)
	if (cached && cached.name === name && cached.description === description) {
		return cached
	}
	const built = {
		name,
		description,
		nameWords: tokens(name),
		descriptionWords: tokens(description),
	}
	toolTokenCache.set(entry, built)
	return built
}

/** Catalog entries ranked by how many words of `query` their name and description share. */
export function rankTools(query: string, entries: Record<string, Tool>): Array<[string, Tool]> {
	const words = tokens(query).filter((word) => word.length >= 2 && !STOP_WORDS.has(word))
	if (words.length === 0) return []
	const matches: Array<{ name: string; entry: Tool; score: number }> = []
	for (const name in entries) {
		if (!Object.hasOwn(entries, name)) continue
		const entry = entries[name]
		if (!entry) continue
		const { nameWords, descriptionWords } = cachedToolWords(name, entry)
		let score = 0
		for (const word of words) {
			if (nameWords.some((w) => w.startsWith(word))) score += 2
			if (descriptionWords.some((w) => w.startsWith(word))) score += 1
		}
		if (score > 0) matches.push({ name, entry, score })
	}
	matches.sort((a, b) => b.score - a.score)
	return matches.slice(0, MAX_RESULTS).map(({ name, entry }) => [name, entry])
}

const STOP_WORDS = new Set([
	'the',
	'and',
	'for',
	'with',
	'from',
	'that',
	'this',
	'what',
	'any',
	'all',
	'can',
	'you',
	'are',
	'our',
	'to',
	'of',
	'in',
	'on',
	'at',
	'by',
	'is',
	'it',
	'as',
	'or',
	'an',
	'be',
	'do',
	'go',
	'if',
	'me',
	'my',
	'no',
	'so',
	'up',
	'we',
])

function isRunningAsyncToolHandle(output: unknown): boolean {
	if (!output || typeof output !== 'object') return false
	const record = output as Record<string, unknown>
	return typeof record.handleId === 'string' && record.status === 'running'
}

function tokens(text: string): string[] {
	return text.toLowerCase().match(/[a-z0-9]+/g) ?? []
}
