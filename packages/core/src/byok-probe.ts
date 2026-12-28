// A lightweight reachability check for a BYOK key: one GET to the provider's (or the customer's own gateway's)
// model list with the credentials attached. It runs only when an admin asks to test a key; turns never wait on
// it. The key is sent to the endpoint it is for and nowhere else, and no verdict or detail ever carries it.
import type { ByokKeyVerdict } from '@hare/data'
import { readJson } from './byok-model-list'
import { type ByokConnection, modelsEndpoint, type ProviderFetch } from './byok-endpoint'

/** Shortest key worth sending anywhere; anything shorter is a typo, not a credential. */
const MIN_KEY_LENGTH = 8

/** Whether a Google error names the key as the problem (`ErrorInfo.reason`). */
async function saysKeyInvalid(response: Response): Promise<boolean> {
	const body = await readJson(response).catch(() => null)
	return JSON.stringify(body).includes('"API_KEY_INVALID"')
}

/**
 * Asks the endpoint a key is used against whether it accepts the key.
 *
 * - `valid`: the endpoint answered and did not refuse the key.
 * - `invalid`: the endpoint answered 401 or 403, Google said the key is not one, or it is too short to be one.
 * - `unreachable`: nothing was learned about the key — the base URL is one hare does not call, it did not
 *   answer in time, it failed (5xx), redirected, or a custom base URL has no model list at that path.
 *
 * A custom provider saved without a base URL has no endpoint of its own to ask, so only the key's shape is
 * checked. A gateway whose model list is public (OpenRouter) proves the URL, not the key; a Cloudflare AI
 * Gateway checks its own token, not a provider key sent beside it.
 */
export async function probeProviderKey(
	options: ByokConnection & {
		hareHosts?: readonly string[]
		fetch?: ProviderFetch
		timeoutMs?: number
	},
): Promise<ByokKeyVerdict> {
	const apiKey = options.apiKey?.trim() || null
	const gatewayToken = options.gatewayToken?.trim() || null
	const secrets = [apiKey, gatewayToken].filter((secret) => secret !== null)
	if (secrets.length === 0 || secrets.some((secret) => secret.length < MIN_KEY_LENGTH)) {
		return { status: 'invalid', detail: 'The key is too short to be a provider key.' }
	}
	const endpoint = modelsEndpoint({ ...options, apiKey, gatewayToken })
	if (endpoint.status === 'none') return { status: 'valid' }
	if (endpoint.status === 'refused') {
		return {
			status: 'unreachable',
			detail: 'Hare does not call this base URL. Use https and a public host name.',
		}
	}
	const { host } = endpoint
	let response: Response
	try {
		response = await endpoint.send()
	} catch {
		return { status: 'unreachable', detail: `${host} did not answer.` }
	}
	const { status } = response
	// Google answers a wrong key with a 400 that only its body tells from any other bad request.
	const googleRefused =
		endpoint.style === 'google' && status === 400 && (await saysKeyInvalid(response))
	if (!response.bodyUsed) await response.body?.cancel().catch(() => {})
	if (status === 401 || status === 403 || googleRefused) {
		return { status: 'invalid', detail: `${host} refused the key (HTTP ${status}).` }
	}
	if (status >= 500 || (status >= 300 && status < 400)) {
		return { status: 'unreachable', detail: `${host} answered HTTP ${status}.` }
	}
	if (status === 404 && options.baseUrl?.trim() && options.provider !== 'minimax') {
		return {
			status: 'unreachable',
			detail: `${host} has no model list at this base URL (HTTP 404). Check the path, e.g. a trailing /v1.`,
		}
	}
	return { status: 'valid' }
}
