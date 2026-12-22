import { isPrivateOrLocalHost } from 'agents/webfetch'

// Which MCP server URLs hare may call. hare-web checks on save and HareChat checks again before connecting,
// so a definition written some other way still cannot point the agent at a private or hare-owned host.

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const EXTRA_PRIVATE_SUFFIXES = ['.local', '.lan', '.home.arpa']
/** Hosts hare calls with its own credentials; never a user's MCP server (plan §13 risk 5). */
const CLOUDFLARE_API_HOSTS = ['api.cloudflare.com']

const within = (host: string, owned: string) => host === owned || host.endsWith(`.${owned}`)

/** Extracts a lowercased hostname (no port, no trailing dot) from a hostname or URL origin. */
export function normalizeMcpHost(input: string): string {
	const trimmed = input.trim().toLowerCase()
	if (!trimmed) return ''
	if (trimmed.includes('://')) {
		try {
			return new URL(trimmed).hostname.toLowerCase().replace(/\.$/, '')
		} catch {
			return ''
		}
	}
	return trimmed.split(':')[0].replace(/\.$/, '')
}

/**
 * Why an MCP server URL is refused, or null: https to a public DNS name, never an IP, a private name,
 * `api.cloudflare.com`, or any configured host hare owns (e.g. hare-web and hare-agents).
 */
export function mcpUrlProblem(
	url: string,
	options: { hareHosts: readonly string[] },
): string | null {
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		return 'Not a URL'
	}
	if (parsed.protocol !== 'https:') return 'Use https'
	const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
	if (IPV4.test(host) || host.startsWith('[')) return 'Use a host name, not an IP address'
	if (
		!host.includes('.') ||
		isPrivateOrLocalHost(host) ||
		EXTRA_PRIVATE_SUFFIXES.some((s) => host.endsWith(s))
	)
		return 'Use a public host name'
	const owned = [
		...CLOUDFLARE_API_HOSTS,
		...options.hareHosts.map(normalizeMcpHost).filter(Boolean),
	]
	if (owned.some((h) => within(host, h))) return 'An MCP server cannot be hare itself'
	return null
}
