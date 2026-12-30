const MAX_SERVERS = 20
const MAX_ERROR_LENGTH = 200

const UNAVAILABLE_STATES = new Set(['failed', 'rejected', 'authenticating'])

function sanitizeError(error: string | null | undefined): string {
	if (!error) return ''
	return error
		.replace(/[`<>]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MAX_ERROR_LENGTH)
		.trimEnd()
}

function formatServerLine(server: {
	name: string
	state: string
	error?: string | null
}): string {
	if (server.state === 'authenticating') {
		return `- ${server.name}: needs the user to sign in (Settings → Connectors)`
	}
	const error = sanitizeError(server.error)
	const suffix = error ? ` (${error})` : ''
	if (server.state === 'rejected') {
		return `- ${server.name}: refused${suffix}`
	}
	return `- ${server.name}: failed to connect${suffix}`
}

export function mcpUnavailableNote(
	servers: ReadonlyArray<{ name: string; state: string; error?: string | null }>,
): string | null {
	const unavailable = servers.filter((server) => UNAVAILABLE_STATES.has(server.state))
	if (unavailable.length === 0) return null
	const shown = unavailable.slice(0, MAX_SERVERS)
	const lines = [
		'## Connectors unavailable this turn',
		'These MCP servers are configured for this agent but their tools are not available right now. If the user asks for one, say it is configured but unavailable and why; do not say it does not exist or offer to add it.',
		...shown.map(formatServerLine),
	]
	const remaining = unavailable.length - shown.length
	if (remaining > 0) {
		lines.push(`and ${remaining} more`)
	}
	return lines.join('\n')
}
