// A lightweight reachability check for a stored BYOK key: one GET to the provider's (or the customer's
// own gateway's) model list with the key attached. It runs only when an admin asks to test a key; turns
// never wait on it. The key is sent to the endpoint the key was saved for and nowhere else, and no
// verdict or detail ever carries it.
import type { ByokKeyVerdict } from '@hare/data'
import { mcpUrlProblem } from '@hare/definition'

/** How long a provider may take to answer the probe before it counts as unreachable. */
export const BYOK_PROBE_TIMEOUT_MS = 8000

/** The vendor API a known provider's key is checked against when no base URL was saved with it. */
export const BYOK_DEFAULT_BASE_URLS: Readonly<Record<string, string>> = {
	anthropic: 'https://api.anthropic.com/v1',
	openai: 'https://api.openai.com/v1',
	google: 'https://generativelanguage.googleapis.com/v1beta',
	minimax: 'https://api.minimax.io/v1',
}

/** The one request the probe makes; the global `fetch` fits, and a test can stand in for the provider. */
export type ProviderFetch = (
	url: string,
	init: {
		method: 'GET'
		headers: Record<string, string>
		redirect: 'manual'
		signal: AbortSignal
	},
) => Promise<Response>

/** Shortest key worth sending anywhere; anything shorter is a typo, not a credential. */
const MIN_KEY_LENGTH = 8

/** Whether a custom base URL speaks the Anthropic API (the same test the runtime uses to pick a client). */
function isAnthropicCompatible(options: { provider: string; baseUrl: string | null }): boolean {
	if (options.provider === 'anthropic') return true
	if (options.provider in BYOK_DEFAULT_BASE_URLS || !options.baseUrl) return false
	return /\/anthropic(?:\/|$)/i.test(options.baseUrl)
}

/** The credential header each API family reads the key from. */
function authHeaders(options: {
	provider: string
	apiKey: string
	baseUrl: string | null
}): Record<string, string> {
	if (isAnthropicCompatible(options)) {
		return { 'x-api-key': options.apiKey, 'anthropic-version': '2023-06-01' }
	}
	if (options.provider === 'google') return { 'x-goog-api-key': options.apiKey }
	return { authorization: `Bearer ${options.apiKey}` }
}

/**
 * Asks the endpoint a key is used against whether it accepts the key.
 *
 * - `valid`: the endpoint answered and did not refuse the key.
 * - `invalid`: the endpoint answered 401 or 403, or the key is too short to be one.
 * - `unreachable`: nothing was learned about the key — the base URL is one hare does not call, it did not
 *   answer in time, it failed (5xx), redirected, or a custom base URL has no model list at that path.
 *
 * A custom provider saved without a base URL has no endpoint of its own to ask, so only the key's shape is
 * checked. A gateway whose model list is public (OpenRouter) proves the URL, not the key.
 */
export async function probeProviderKey(options: {
	provider: string
	apiKey: string
	baseUrl: string | null
	hareHosts?: readonly string[]
	fetch?: ProviderFetch
	timeoutMs?: number
}): Promise<ByokKeyVerdict> {
	const apiKey = options.apiKey.trim()
	if (apiKey.length < MIN_KEY_LENGTH) {
		return { status: 'invalid', detail: 'The stored key is too short to be a provider key.' }
	}
	const custom = options.baseUrl?.trim() || null
	const base = custom ?? BYOK_DEFAULT_BASE_URLS[options.provider]
	if (!base) return { status: 'valid' }
	if (custom && mcpUrlProblem(custom, { hareHosts: options.hareHosts ?? [] })) {
		return {
			status: 'unreachable',
			detail: 'Hare does not call this base URL. Use https and a public host name.',
		}
	}
	const url = `${base.replace(/\/+$/, '')}/models`
	const host = new URL(url).host
	const send: ProviderFetch = options.fetch ?? ((input, init) => fetch(input, init))
	let response: Response
	try {
		response = await send(url, {
			method: 'GET',
			headers: {
				accept: 'application/json',
				...authHeaders({ ...options, apiKey, baseUrl: custom }),
			},
			// A redirect could carry the key to a host nobody saved it for.
			redirect: 'manual',
			signal: AbortSignal.timeout(options.timeoutMs ?? BYOK_PROBE_TIMEOUT_MS),
		})
	} catch {
		return { status: 'unreachable', detail: `${host} did not answer.` }
	}
	// Only the status matters; the body is never read.
	await response.body?.cancel().catch(() => {})
	const { status } = response
	if (status === 401 || status === 403) {
		return { status: 'invalid', detail: `${host} refused the key (HTTP ${status}).` }
	}
	if (status >= 500 || (status >= 300 && status < 400)) {
		return { status: 'unreachable', detail: `${host} answered HTTP ${status}.` }
	}
	if (status === 404 && custom) {
		return {
			status: 'unreachable',
			detail: `${host} has no model list at this base URL (HTTP 404). Check the path, e.g. a trailing /v1.`,
		}
	}
	return { status: 'valid' }
}
