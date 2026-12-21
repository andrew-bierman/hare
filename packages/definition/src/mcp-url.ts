// Which MCP server URLs hare may call. hare-web checks on save and HareChat checks again before connecting,
// so a definition written some other way still cannot point the agent at a private or hare-owned host.

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const PRIVATE_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home.arpa']
/** Hosts hare runs on or calls with its own credentials; never a user's MCP server (plan §13 risk 5). */
const RESERVED_HOSTS = ['biermancollective.com', 'api.cloudflare.com']

const within = (host: string, apex: string) => host === apex || host.endsWith(`.${apex}`)

/**
 * Why an MCP server URL is refused, or null: https to a public DNS name, never an IP, a private name,
 * `hareHost` (the host hare is served on) or another host hare owns.
 */
export function mcpUrlProblem(url: string, hareHost: string): string | null {
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		return 'Not a URL'
	}
	if (parsed.protocol !== 'https:') return 'Use https'
	const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
	if (IPV4.test(host) || host.startsWith('[')) return 'Use a host name, not an IP address'
	if (!host.includes('.') || host === 'localhost' || PRIVATE_SUFFIXES.some((s) => host.endsWith(s)))
		return 'Use a public host name'
	const hare = hareHost.toLowerCase()
	if ((hare && within(host, hare)) || RESERVED_HOSTS.some((apex) => within(host, apex)))
		return 'An MCP server cannot be hare itself'
	return null
}
