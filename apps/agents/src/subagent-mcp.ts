// How a sub-agent reaches its MCP servers. A sub-agent runs as a facet of its parent's HareChat, where
// an OAuth callback cannot arrive, so the servers and their tokens stay on the sub-agent's own member
// instance (`{agentId}.{userId}`), where the member signs in. The facet gets tool descriptions from that
// instance and sends each call back to it; no token or sign-in URL ever crosses.
import type { McpToolAnnotations } from '@hare/definition'
import { jsonSchema, type ToolSet, tool } from 'ai'

/** One tool of a connected server, as plain data that crosses Durable Object RPC. */
export interface McpToolDescriptor {
	serverId: string
	name: string
	title?: string
	description?: string
	inputSchema?: Record<string, unknown>
	annotations?: McpToolAnnotations
}

/**
 * What a facet calls on the instance that owns the servers. Spelled out because Workers RPC types turn a
 * method returning arbitrary JSON into `never`.
 */
export interface McpOwner {
	listMcpToolDescriptors(orgId: string): Promise<McpToolDescriptor[]>
	callMcpTool(
		orgId: string,
		input: { serverId: string; name: string; args: Record<string, unknown> },
	): Promise<unknown>
}

const EMPTY_OBJECT_SCHEMA = jsonSchema<Record<string, unknown>>({ type: 'object' })
const MAX_COMPILED_INPUT_SCHEMAS = 512
// Keyed by content, not object identity: Durable Object RPC clones descriptors on every turn.
const compiledInputSchemas = new Map<
	string,
	ReturnType<typeof jsonSchema<Record<string, unknown>>>
>()

function resolveInputSchema(raw: Record<string, unknown> | undefined) {
	if (!raw) return EMPTY_OBJECT_SCHEMA
	const key = JSON.stringify(raw)
	let cached = compiledInputSchemas.get(key)
	if (!cached) {
		if (compiledInputSchemas.size >= MAX_COMPILED_INPUT_SCHEMAS) {
			const oldest = compiledInputSchemas.keys().next().value
			if (oldest !== undefined) compiledInputSchemas.delete(oldest)
		}
		cached = jsonSchema<Record<string, unknown>>(raw)
		compiledInputSchemas.set(key, cached)
	}
	return cached
}

/**
 * The key the Agents SDK gives an MCP tool in a tool set. Approval, tool search and activity counts all
 * match on it, so a proxied tool is named exactly as the SDK would name it.
 */
export function mcpToolKey(entry: { serverId: string; name: string }) {
	const normalizedServerId = entry.serverId.includes('-')
		? entry.serverId.replaceAll('-', '')
		: entry.serverId
	return `tool_${normalizedServerId}_${entry.name}`
}

/** AI SDK tools for another instance's MCP tools; `call` runs one there and throws if the tool failed. */
export function proxiedMcpTools({
	descriptors,
	call,
}: {
	descriptors: McpToolDescriptor[]
	call: (input: {
		serverId: string
		name: string
		args: Record<string, unknown>
	}) => Promise<unknown>
}): ToolSet {
	const tools: ToolSet = {}
	for (const d of descriptors) {
		tools[mcpToolKey(d)] = tool({
			title: d.title,
			description: d.description,
			// The server validates arguments; this only tells the model their shape.
			inputSchema: resolveInputSchema(d.inputSchema),
			execute: (args) => call({ serverId: d.serverId, name: d.name, args }),
		})
	}
	return tools
}
