import {
	type AgentDefinition,
	type McpServerStatus,
	type McpToolAnnotations,
	mcpUrlProblem,
	otlpEndpointProblem,
} from '@hare/definition'
import type { MCPServersState } from 'agents'
import { httpsOnly } from './hare-chat-helpers'
import type { McpToolDescriptor } from './subagent-mcp'

export interface HareHostEnv {
	HARE_WEB_ORIGIN?: string
	HARE_AGENTS_ORIGIN?: string
}

export interface HareRuntimeSecretEnv {
	HARE_CONNECT_SECRET?: string
	VAPID_PRIVATE_KEY?: string
	CF_ANALYTICS_TOKEN?: string
}

/** Resolves the hostnames belonging to hare itself (web + optional agents origin), or a config error message. */
function resolveHareHosts(env: HareHostEnv): { hareHosts: string[] } | string {
	const origin = env.HARE_WEB_ORIGIN?.trim()
	if (!origin) return 'HARE_WEB_ORIGIN is not configured on hare-agents.'
	let hostname: string
	try {
		hostname = new URL(origin).hostname
	} catch {
		return `HARE_WEB_ORIGIN is not a valid URL: ${origin}`
	}
	const agentsOrigin = env.HARE_AGENTS_ORIGIN?.trim()
	return { hareHosts: agentsOrigin ? [hostname, agentsOrigin] : [hostname] }
}

/** Why hare refuses a server's URL, or null; hare-web and hare-agents hosts are hare's own. */
export function mcpUrlProblemForEnv(env: HareHostEnv, url: string): string | null {
	const hosts = resolveHareHosts(env)
	return typeof hosts === 'string' ? hosts : mcpUrlProblem(url, hosts)
}

/** Why hare refuses an OTLP endpoint URL, or null. */
export function otlpEndpointProblemForEnv(env: HareHostEnv, url: string): string | null {
	const hosts = resolveHareHosts(env)
	return typeof hosts === 'string' ? hosts : otlpEndpointProblem(url, hosts)
}

/** Extracts non-empty runtime secrets that must be redacted from tool results and logs. */
export function runtimeSecretsFromEnv(env: HareRuntimeSecretEnv): string[] {
	const secrets: string[] = []
	if (typeof env.HARE_CONNECT_SECRET === 'string' && env.HARE_CONNECT_SECRET.length > 0) {
		secrets.push(env.HARE_CONNECT_SECRET)
	}
	if (typeof env.VAPID_PRIVATE_KEY === 'string' && env.VAPID_PRIVATE_KEY.length > 0) {
		secrets.push(env.VAPID_PRIVATE_KEY)
	}
	if (typeof env.CF_ANALYTICS_TOKEN === 'string' && env.CF_ANALYTICS_TOKEN.length > 0) {
		secrets.push(env.CF_ANALYTICS_TOKEN)
	}
	return secrets
}

/** The transport a stored MCP server was registered with; the SDK default is `auto`. */
export function registeredMcpTransport(serverOptions: string | null): string {
	if (!serverOptions) return 'auto'
	try {
		const parsed = JSON.parse(serverOptions) as { transport?: { type?: unknown } }
		return typeof parsed.transport?.type === 'string' ? parsed.transport.type : 'auto'
	} catch {
		return 'unknown'
	}
}

function buildOneServerStatus(options: {
	entry: AgentDefinition['mcp']['servers'][number]
	hosts: { hareHosts: string[] } | string
	servers: MCPServersState['servers']
	serverTools: string[]
	checkedAt: string
}): McpServerStatus {
	const { entry, hosts, servers, serverTools, checkedAt } = options
	const problem = typeof hosts === 'string' ? hosts : mcpUrlProblem(entry.url, hosts)
	const server = problem ? undefined : servers[entry.name]
	const state = problem ? 'rejected' : (server?.state ?? 'connecting')
	const authUrl = server?.state === 'authenticating' ? httpsOnly(server.auth_url) : null
	const tools = problem ? [] : serverTools
	const authState =
		state === 'authenticating'
			? 'authenticating'
			: server?.auth_url
				? 'authenticated'
				: state === 'ready' || state === 'connected'
					? 'none'
					: undefined
	return {
		name: entry.name,
		url: entry.url,
		state,
		authUrl,
		error: problem ?? server?.error ?? null,
		transport: entry.transport,
		...(authState ? { authState } : {}),
		lastCheckedAt: checkedAt,
		...(state === 'ready' || state === 'connected' ? { lastConnectedAt: checkedAt } : {}),
		toolCount: tools.length,
		tools,
	}
}

/** Builds `McpServerStatus[]` for all configured servers, parsing `HARE_WEB_ORIGIN` once per snapshot. */
export function buildMcpServerStatus(options: {
	def: AgentDefinition
	mcpState: MCPServersState
	env: HareHostEnv
}): McpServerStatus[] {
	const { def, mcpState, env } = options
	const hosts = resolveHareHosts(env)
	const servers = mcpState.servers
	const toolsByServer = new Map<string, string[]>()
	for (const tool of mcpState.tools ?? []) {
		const list = toolsByServer.get(tool.serverId)
		if (list) list.push(tool.name)
		else toolsByServer.set(tool.serverId, [tool.name])
	}
	const checkedAt = new Date().toISOString()
	return def.mcp.servers.map((entry) =>
		buildOneServerStatus({
			entry,
			hosts,
			servers,
			serverTools: toolsByServer.get(entry.name) ?? [],
			checkedAt,
		}),
	)
}

/**
 * Resolves the status of a single MCP server without building snapshots or tool lists for every server.
 * Used on the per-tool-call async execution gate in `HareChat`.
 */
export function findMcpServerStatus(options: {
	def: AgentDefinition
	mcpState: MCPServersState
	env: HareHostEnv
	serverId: string
}): McpServerStatus | undefined {
	const entry = options.def.mcp.servers.find((s) => s.name === options.serverId)
	if (!entry) return undefined
	const hosts = resolveHareHosts(options.env)
	const serverTools: string[] = []
	for (const tool of options.mcpState.tools ?? []) {
		if (tool.serverId === options.serverId) serverTools.push(tool.name)
	}
	return buildOneServerStatus({
		entry,
		hosts,
		servers: options.mcpState.servers,
		serverTools,
		checkedAt: new Date().toISOString(),
	})
}

/** Builds sub-agent facet tool descriptors for allowed, non-rejected MCP servers in a single pass. */
export function buildMcpToolDescriptors(options: {
	def: AgentDefinition
	tools: ReadonlyArray<{
		serverId: string
		name: string
		title?: string
		description?: string
		inputSchema: McpToolDescriptor['inputSchema']
		annotations?: McpToolAnnotations & { title?: string }
	}>
	env: HareHostEnv
}): McpToolDescriptor[] {
	const { def, tools, env } = options
	const hosts = resolveHareHosts(env)
	const offered = new Set<string>()
	for (const server of def.mcp.servers) {
		if (server.approval === 'never') continue
		const problem = typeof hosts === 'string' ? hosts : mcpUrlProblem(server.url, hosts)
		if (!problem) offered.add(server.name)
	}
	if (offered.size === 0) return []
	const descriptors: McpToolDescriptor[] = []
	for (const tool of tools) {
		if (!offered.has(tool.serverId)) continue
		descriptors.push({
			serverId: tool.serverId,
			name: tool.name,
			title: tool.title ?? tool.annotations?.title,
			description: tool.description,
			inputSchema: tool.inputSchema,
			annotations: tool.annotations,
		})
	}
	return descriptors
}
