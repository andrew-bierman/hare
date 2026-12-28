import {
	type AgentDefinition,
	type McpApprovalMode,
	MCP_TRANSPORT_TYPES,
	type McpTransportType,
} from '@hare/definition'

type McpServer = AgentDefinition['mcp']['servers'][number]

/** MCP connect timeout bounds and units, matching `settings-layout.ts` and the definition schema. */
export const MCP_CONNECT_TIMEOUT_FIELD = {
	label: 'Connect timeout (seconds)',
	hint: 'How long a turn waits for configured MCP servers to finish connecting before starting. 0–15 seconds (0–15,000 ms), default 5 seconds; 0 means do not wait.',
	min: 0,
	max: 15_000,
	step: 1_000,
	scale: 1_000,
} as const

export const MCP_TRANSPORT_LABELS: Record<McpTransportType, string> = {
	auto: 'Auto',
	sse: 'SSE',
	'streamable-http': 'Streamable HTTP',
}

/** Transport choices offered in the MCP settings UI, in schema order. */
export const MCP_TRANSPORT_OPTIONS: ReadonlyArray<{
	value: McpTransportType
	label: string
}> = MCP_TRANSPORT_TYPES.map((value) => ({ value, label: MCP_TRANSPORT_LABELS[value] }))

export const MCP_TRANSPORT_HINT =
	'Auto negotiates Streamable HTTP and falls back to SSE. SSE or Streamable HTTP forces that transport.'

/** Form path of a saved MCP server's field, matching the definition schema. */
export function mcpServerFieldPath(index: number, field: 'transport' | 'approval' | 'elicitation') {
	return `mcp.servers[${index}].${field}` as const
}

/** Builds the definition entry pushed by the Add server form. */
export function newMcpServer(input: {
	name: string
	url: string
	transport: McpTransportType
	approval?: McpApprovalMode
}): McpServer {
	return {
		name: input.name,
		url: input.url,
		transport: input.transport,
		approval: input.approval ?? 'auto',
		elicitation: 'off',
	}
}
