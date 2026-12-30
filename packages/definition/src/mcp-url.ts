import { redact } from '@hare/kit/browser'
import { isPrivateOrLocalHost } from 'agents/webfetch'

// Which MCP server URLs hare may call. hare-web checks on save and HareChat checks again before connecting,
// so a definition written some other way still cannot point the agent at a private or hare-owned host.

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const EXTRA_PRIVATE_SUFFIXES = ['.local', '.lan', '.home.arpa']
/** Hosts hare calls with its own credentials; never a user's MCP server (plan §13 risk 5). */
const CLOUDFLARE_API_HOSTS = ['api.cloudflare.com']
const SECRET_QUERY_KEY =
	/^(?:api[_-]?key|apikey|access[_-]?token|auth(?:orization)?|bearer|credential(?:s)?|ingest[_-]?key|key|license[_-]?key|otlp[_-]?token|pass(?:wd|word)?|pwd|secret|sig(?:nature)?|token|x-api-key)$/i
const SECRET_QUERY_SUBSTRING =
	/(?:api[_-]?key|token|secret|password|passwd|credential|(?:^|[_-])auth(?:[_-]|$)|(?:^|[_-])sig(?:nature)?(?:[_-]|$))/i

function isSecretQueryParam(key: string, value: string): boolean {
	return SECRET_QUERY_KEY.test(key) || SECRET_QUERY_SUBSTRING.test(key) || redact(value) !== value
}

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

function validateMcpUrl(
	url: string,
	options: { hareHosts: readonly string[] },
): { parsed: URL; problem: null } | { parsed: null; problem: string } {
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		return { parsed: null, problem: 'Not a URL' }
	}
	if (parsed.protocol !== 'https:') return { parsed: null, problem: 'Use https' }
	if (parsed.username || parsed.password) {
		return { parsed: null, problem: 'URL cannot contain credentials' }
	}
	const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
	if (IPV4.test(host) || host.startsWith('[')) {
		return { parsed: null, problem: 'Use a host name, not an IP address' }
	}
	if (
		!host.includes('.') ||
		isPrivateOrLocalHost(host) ||
		EXTRA_PRIVATE_SUFFIXES.some((s) => host.endsWith(s))
	) {
		return { parsed: null, problem: 'Use a public host name' }
	}
	for (const owned of CLOUDFLARE_API_HOSTS) {
		if (within(host, owned)) {
			return { parsed: null, problem: 'An MCP server cannot be hare itself' }
		}
	}
	for (const rawOwned of options.hareHosts) {
		const owned = normalizeMcpHost(rawOwned)
		if (owned && within(host, owned)) {
			return { parsed: null, problem: 'An MCP server cannot be hare itself' }
		}
	}
	return { parsed, problem: null }
}

/**
 * Why an MCP server URL is refused, or null: https to a public DNS name, never an IP, a private name,
 * `api.cloudflare.com`, or any configured host hare owns (e.g. hare-web and hare-agents).
 */
export function mcpUrlProblem(
	url: string,
	options: { hareHosts: readonly string[] },
): string | null {
	return validateMcpUrl(url, options).problem
}

/**
 * Why an OTLP endpoint URL is refused, or null: all `mcpUrlProblem` rules (https, no userinfo,
 * public DNS host, not hare itself) plus no secret-looking query parameters.
 */
export function otlpEndpointProblem(
	url: string,
	options: { hareHosts: readonly string[] },
): string | null {
	const checked = validateMcpUrl(url, options)
	if (checked.problem !== null) return checked.problem
	const { parsed } = checked
	if (parsed.hash || url.includes('#')) return 'Remove fragments from the OTLP endpoint URL'
	for (const [key, value] of parsed.searchParams.entries()) {
		if (isSecretQueryParam(key, value)) {
			return 'Remove credentials from the OTLP endpoint URL query string'
		}
	}
	return null
}

/**
 * Masks any userinfo (`user:pass@`) or secret-looking query parameter values in an endpoint URL
 * so credentials are never echoed back in API responses or UI text.
 */
export function maskEndpointCredentials(url: string): string {
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		return '***'
	}
	if (parsed.username) parsed.username = '***'
	if (parsed.password) parsed.password = '***'
	parsed.hash = ''
	for (const [key, value] of [...parsed.searchParams.entries()]) {
		if (isSecretQueryParam(key, value)) {
			parsed.searchParams.set(key, '***')
		}
	}
	return parsed.toString()
}
