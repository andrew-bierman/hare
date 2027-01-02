// How a sub-agent reaches its MCP servers. A sub-agent runs as a facet of its parent's HareChat, where
// an OAuth callback cannot arrive, so the servers and their tokens stay on the sub-agent's own member
// instance (`{agentId}.{userId}`), where the member signs in. The facet gets tool descriptions from that
// instance and sends each call back to it; no token or sign-in URL ever crosses.
import type { McpServerStatus, McpToolAnnotations } from '@hare/definition'
import { jsonSchema, type ToolSet, tool } from 'ai'
import { describeError } from './describe-error'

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
	listMcpServerStatuses(
		orgId: string,
	): Promise<Array<Pick<McpServerStatus, 'name' | 'state' | 'error'>>>
	callMcpTool(
		orgId: string,
		input: {
			serverId: string
			name: string
			args: Record<string, unknown>
			/**
			 * Live chat instance that may show a prompt when the server asks for input; null when no one can
			 * answer. Omitted keeps the owner's own chat as the destination.
			 */
			promptTo?: string | null
			/** Names this call to `cancelMcpTool`: an `AbortSignal` does not cross Durable Object RPC. */
			callId?: string
		},
	): Promise<unknown>
	cancelMcpTool(callId: string): Promise<void>
}

/** Runs one tool on its owner, ending the call there when `signal` aborts. */
export async function callOnOwner({
	owner,
	orgId,
	input,
	signal,
}: {
	owner: Pick<McpOwner, 'callMcpTool' | 'cancelMcpTool'>
	orgId: string
	input: Parameters<McpOwner['callMcpTool']>[1]
	signal?: AbortSignal
}): Promise<unknown> {
	signal?.throwIfAborted()
	const callId = crypto.randomUUID()
	const result = owner.callMcpTool(orgId, { ...input, callId })
	const cancel = () =>
		void owner
			.cancelMcpTool(callId)
			.catch((error: unknown) =>
				console.warn('Cancelling a proxied MCP call failed', describeError(error)),
			)
	signal?.addEventListener('abort', cancel)
	try {
		return await result
	} finally {
		signal?.removeEventListener('abort', cancel)
	}
}

const EMPTY_OBJECT_SCHEMA = jsonSchema<Record<string, unknown>>({ type: 'object' })

// `jsonSchema()` only wraps the raw schema in a small object (no compilation or validation), so
// building one per descriptor is cheaper than serializing the whole schema tree to cache it.
function resolveInputSchema(raw: Record<string, unknown> | undefined) {
	return raw ? jsonSchema<Record<string, unknown>>(raw) : EMPTY_OBJECT_SCHEMA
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
	call: (
		input: { serverId: string; name: string; args: Record<string, unknown> },
		signal: AbortSignal | undefined,
	) => Promise<unknown>
}): ToolSet {
	const tools: ToolSet = {}
	for (const d of descriptors) {
		tools[mcpToolKey(d)] = tool({
			title: d.title,
			description: d.description,
			// The server validates arguments; this only tells the model their shape.
			inputSchema: resolveInputSchema(d.inputSchema),
			execute: (args, options) =>
				call({ serverId: d.serverId, name: d.name, args }, options?.abortSignal),
		})
	}
	return tools
}
