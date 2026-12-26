// The model-list endpoint of a provider or gateway: where it is, which headers it takes, and whether hare may
// call it. The key probe and the model list both ask it, with the same credentials a turn would use.
import {
	type ByokApiStyle,
	byokApiStyle,
	cloudflareGatewayHeaders,
	mcpUrlProblem,
} from '@hare/definition'

/** The vendor API a known provider's key is checked against when no base URL was saved with it. */
export const BYOK_DEFAULT_BASE_URLS: Readonly<Record<string, string>> = {
	anthropic: 'https://api.anthropic.com/v1',
	openai: 'https://api.openai.com/v1',
	google: 'https://generativelanguage.googleapis.com/v1beta',
	minimax: 'https://api.minimax.io/v1',
}

/** How long a provider may take to answer before it counts as unreachable. */
export const BYOK_REQUEST_TIMEOUT_MS = 8000

/** The one request hare makes to a provider outside a turn; the global `fetch` fits, and a test can stand in. */
export type ProviderFetch = (
	url: string,
	init: {
		method: 'GET'
		headers: Record<string, string>
		redirect: 'manual'
		signal: AbortSignal
	},
) => Promise<Response>

/** A provider's credentials and where they are used: either secret may be missing, never both. */
export interface ByokConnection {
	provider: string
	apiKey: string | null
	/** Sent only to a Cloudflare AI Gateway, in its own header. */
	gatewayToken?: string | null
	baseUrl: string | null
}

/** The credential header each API family reads the key from (the same styles the runtime picks a client by). */
function keyHeaders(style: ByokApiStyle, apiKey: string | null): Record<string, string> {
	switch (style) {
		case 'anthropic':
			return { 'anthropic-version': '2023-06-01', ...(apiKey && { 'x-api-key': apiKey }) }
		case 'google':
			return apiKey ? { 'x-goog-api-key': apiKey } : {}
		default:
			return apiKey ? { authorization: `Bearer ${apiKey}` } : {}
	}
}

/** `none`: the provider has no endpoint of its own to ask. `refused`: hare does not call its base URL. */
export type ModelsEndpoint =
	| { status: 'none' }
	| { status: 'refused' }
	| {
			status: 'ok'
			host: string
			style: ByokApiStyle
			send: () => Promise<Response>
	  }

export function modelsEndpoint(
	options: ByokConnection & {
		hareHosts?: readonly string[]
		fetch?: ProviderFetch
		timeoutMs?: number
		/** Asks for the longest page a vendor allows, instead of its first few models. */
		fullPage?: boolean
	},
): ModelsEndpoint {
	const custom = options.baseUrl?.trim() || null
	const base = custom ?? BYOK_DEFAULT_BASE_URLS[options.provider]
	if (!base) return { status: 'none' }
	if (custom && mcpUrlProblem(custom, { hareHosts: options.hareHosts ?? [] })) {
		return { status: 'refused' }
	}
	const style = byokApiStyle({ provider: options.provider, baseUrl: custom })
	const page = style === 'anthropic' ? '?limit=1000' : style === 'google' ? '?pageSize=1000' : ''
	const url = `${base.replace(/\/+$/, '')}/models${options.fullPage ? page : ''}`
	const send: ProviderFetch = options.fetch ?? ((input, init) => fetch(input, init))
	return {
		status: 'ok',
		host: new URL(url).host,
		style,
		send: () =>
			send(url, {
				method: 'GET',
				headers: {
					accept: 'application/json',
					...keyHeaders(style, options.apiKey),
					...cloudflareGatewayHeaders({ baseUrl: custom, gatewayToken: options.gatewayToken }),
				},
				// A redirect could carry the key to a host nobody saved it for.
				redirect: 'manual',
				signal: AbortSignal.timeout(options.timeoutMs ?? BYOK_REQUEST_TIMEOUT_MS),
			}),
	}
}
