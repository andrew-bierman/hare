import { SELF_SETTINGS_READ_TOOL, SELF_SETTINGS_WRITE_TOOL } from './self-settings'
import type { AgentDefinition, McpApprovalMode, ToolApprovalGroup } from './schema'

/** Effective approval decision for a tool call. */
export type EffectiveApprovalMode = 'always' | 'ask' | 'never'

/** Relevant MCP tool annotation hints (per MCP spec, unannotated tools are presumed destructive). */
export interface McpToolAnnotations {
	readOnlyHint?: boolean
	destructiveHint?: boolean
}

const WORKSPACE_TOOLS = new Set([
	'read',
	'ls',
	'find',
	'grep',
	'write',
	'edit',
	'delete',
	'exec',
	'publish',
])

/** The codemode tool: runs model-written JavaScript in a Dynamic Worker (`tools.codeExecution`). */
export const CODE_EXECUTION_TOOL_NAME = 'execute'

/** Maps a built-in tool name to its definition tool group, or null if not a grouped built-in tool. */
export function toolGroupFor(toolName: string): ToolApprovalGroup | null {
	if (toolName === 'web_search') return 'webSearch'
	if (toolName === 'web_fetch') return 'webFetch'
	if (
		toolName === 'schedule_reminder' ||
		toolName === 'list_reminders' ||
		toolName === 'cancel_reminder'
	) {
		return 'reminders'
	}
	if (toolName === 'search_history') return 'historySearch'
	if (WORKSPACE_TOOLS.has(toolName)) return 'workspace'
	if (toolName === CODE_EXECUTION_TOOL_NAME) return 'codeExecution'
	if (toolName === 'browser') return 'browser'
	return null
}

type McpServerEntry = AgentDefinition['mcp']['servers'][number]

interface McpServerApprovalIndex {
	length: number
	byName: Map<string, McpServerEntry>
	prefixes: Array<{
		server: McpServerEntry
		exactPrefix: string
		strippedPrefix: string | null
	}>
}

const serverIndexCache = new WeakMap<readonly McpServerEntry[], McpServerApprovalIndex>()

function getServerApprovalIndex(servers: readonly McpServerEntry[]): McpServerApprovalIndex {
	const cached = serverIndexCache.get(servers)
	if (cached && cached.length === servers.length) return cached
	const byName = new Map<string, McpServerEntry>()
	const prefixes: McpServerApprovalIndex['prefixes'] = []
	for (const server of servers) {
		if (!byName.has(server.name)) byName.set(server.name, server)
		const exactPrefix = `tool_${server.name}_`
		const stripped = server.name.includes('-') ? server.name.replaceAll('-', '') : server.name
		prefixes.push({
			server,
			exactPrefix,
			strippedPrefix: stripped !== server.name ? `tool_${stripped}_` : null,
		})
	}
	const built: McpServerApprovalIndex = { length: servers.length, byName, prefixes }
	serverIndexCache.set(servers, built)
	return built
}

/**
 * Resolves the effective approval mode for a tool against an agent definition.
 * - Built-in tools: disabled boolean toggle or `approval[group] === 'off'` → `'never'`, otherwise
 *   `def.tools.approval[group]`.
 * - MCP tools: matched by `mcpServerId` or `tool_{serverId}_{tool}` prefix (`agents` strips hyphens
 *   from server ids in AI SDK tool keys). `auto` asks unless `readOnlyHint: true` or
 *   `destructiveHint: false` (MCP spec: unannotated tools are presumed destructive).
 * - The agent's own settings (`tools.selfSettings`): reading runs freely; a change always asks, and no setting
 *   can lift that.
 * - Other tools (e.g. `search_tools`, `call_tool`): `'always'`.
 */
export function approvalFor(options: {
	def: Pick<AgentDefinition, 'tools' | 'mcp'>
	toolName: string
	mcpServerId?: string
	mcpAnnotations?: McpToolAnnotations
}): EffectiveApprovalMode {
	const { def, toolName, mcpServerId, mcpAnnotations } = options
	if (toolName === SELF_SETTINGS_READ_TOOL) return def.tools.selfSettings ? 'always' : 'never'
	if (toolName === SELF_SETTINGS_WRITE_TOOL) return def.tools.selfSettings ? 'ask' : 'never'
	const group = toolGroupFor(toolName)
	if (group) {
		const mode = def.tools.approval[group]
		return !def.tools[group] || mode === 'off' ? 'never' : mode
	}

	const servers = def.mcp.servers
	if (servers.length === 0) return 'always'

	let server: McpServerEntry | undefined
	if (mcpServerId !== undefined) {
		server = getServerApprovalIndex(servers).byName.get(mcpServerId)
	} else if (toolName.startsWith('tool_')) {
		for (const entry of getServerApprovalIndex(servers).prefixes) {
			if (
				toolName.startsWith(entry.exactPrefix) ||
				(entry.strippedPrefix !== null && toolName.startsWith(entry.strippedPrefix))
			) {
				server = entry.server
				break
			}
		}
	}

	if (!server) return 'always'
	return mcpApprovalDecision(server.approval, mcpAnnotations)
}

/** Resolves an MCP server's configured mode for a single tool given its annotations. */
export function mcpApprovalDecision(
	mode: McpApprovalMode,
	annotations?: McpToolAnnotations,
): EffectiveApprovalMode {
	if (mode === 'always' || mode === 'ask' || mode === 'never') return mode
	if (annotations?.readOnlyHint === true || annotations?.destructiveHint === false) return 'always'
	return 'ask'
}

/** Human-readable explanation of an MCP server's approval mode for the settings UI. */
export function mcpApprovalHint(mode: McpApprovalMode): string {
	switch (mode) {
		case 'auto':
			return "Auto: asks before tools that aren't marked read-only"
		case 'always':
			return 'Always: runs every tool on this server without asking'
		case 'ask':
			return 'Ask: waits for approval before every tool on this server'
		case 'never':
			return 'Never: hides all tools on this server from the model'
	}
}
