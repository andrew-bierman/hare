import type { AgentDefinition } from './schema'

/** Template capabilities (04-templates §2). A template is offered only when every one it requires is live. */
export const CAPABILITIES = [
	// M1
	'chat',
	'web',
	'reminders',
	'workspace',
	'mcp-client',
	'voice',
	// after M1
	'gateway-models',
	'code',
	'browser',
	'subagents',
	'workflows',
	'approvals',
	'email',
	'channels',
	'task-host',
	'webhooks',
	'ai-search',
	'mcp-server',
	'telephony',
	'containers',
	'push',
	'payments',
] as const
export type Capability = (typeof CAPABILITIES)[number]

/** Capabilities the v1 schema and the chat host support. */
export const SUPPORTED_CAPABILITIES: readonly Capability[] = [
	'chat',
	'web',
	'reminders',
	'workspace',
	'mcp-client',
	'voice',
	'code',
	'browser',
	'workflows',
]

/**
 * Supported capabilities minus those an env flag turns off (`false`), so a capability can ship dark.
 * A flag cannot turn on a capability the schema doesn't support yet.
 */
export function liveCapabilities(
	flags: Partial<Record<Capability, boolean>> = {},
): ReadonlySet<Capability> {
	return new Set(SUPPORTED_CAPABILITIES.filter((capability) => flags[capability] !== false))
}

export const LIVE_CAPABILITIES = liveCapabilities()

/** The capabilities a resolved definition switches on; a template's `requires` must equal this. */
export function capabilitiesOf(def: AgentDefinition): Set<Capability> {
	const used = new Set<Capability>(['chat'])
	if (def.tools.webSearch || def.tools.webFetch) used.add('web')
	if (def.tools.reminders) used.add('reminders')
	if (def.tools.workspace) used.add('workspace')
	if (def.tools.codeExecution) used.add('code')
	if (def.tools.browser) used.add('browser')
	if (def.mcp.servers.length > 0) used.add('mcp-client')
	if (def.voice.enabled) used.add('voice')
	if (def.workflows.length > 0) used.add('workflows')
	return used
}
