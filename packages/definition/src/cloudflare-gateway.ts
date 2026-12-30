// A customer's own Cloudflare AI Gateway: how its URL is built and read, and how it is authenticated. The BYOK
// form, the key probe, the model list and the runtime all read this, so they never disagree.
const GATEWAY_HOST = 'gateway.ai.cloudflare.com'

const ACCOUNT_ID = /^[a-f0-9]{32}$/i
const GATEWAY_ID = /^[A-Za-z0-9_-]{1,64}$/

/** The provider name a Cloudflare AI Gateway is saved under unless the customer picks another. */
export const CLOUDFLARE_GATEWAY_PROVIDER = 'cfgateway'

/** The gateway every Cloudflare account has without creating one. */
export const CLOUDFLARE_DEFAULT_GATEWAY_ID = 'default'

export function cloudflareAccountIdProblem(accountId: string): string | null {
	if (!accountId) return 'Enter your Cloudflare account ID.'
	return ACCOUNT_ID.test(accountId) ? null : 'An account ID is 32 letters and digits (0-9, a-f).'
}

export function cloudflareGatewayIdProblem(gatewayId: string): string | null {
	if (!gatewayId) return 'Enter your gateway ID.'
	return GATEWAY_ID.test(gatewayId)
		? null
		: 'A gateway ID is up to 64 letters, digits, dashes or underscores.'
}

/** The base URL of a gateway's unified endpoint, which reaches every provider the gateway supports. */
export function cloudflareGatewayBaseUrl(options: {
	accountId: string
	gatewayId: string
}): string {
	return `https://${GATEWAY_HOST}/v1/${options.accountId}/${options.gatewayId}/compat`
}

export interface CloudflareGatewayUrl {
	accountId: string
	gatewayId: string
	/**
	 * True for the unified endpoint (`/compat`), whose models are named `<provider>/<model>`. False for a
	 * single provider's own path, such as `/openai`, whose models have the provider's plain names.
	 */
	unified: boolean
}

/** What a base URL says about the Cloudflare AI Gateway it points to, or null when it is not one. */
export function parseCloudflareGatewayUrl(
	baseUrl: string | null | undefined,
): CloudflareGatewayUrl | null {
	const trimmed = baseUrl?.trim()
	// Fast-path: `https://gateway.ai.cloudflare.com/v1/<a>/<g>` is at least 40 chars with `://` at index 5.
	if (!trimmed || trimmed.length < 40 || trimmed.indexOf('://') !== 5) return null
	let url: URL
	try {
		url = new URL(trimmed)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' || url.host !== GATEWAY_HOST) return null
	const [version, accountId, gatewayId, endpoint] = url.pathname.split('/').filter(Boolean)
	if (version !== 'v1' || !accountId || !gatewayId) return null
	return { accountId, gatewayId, unified: endpoint === 'compat' }
}

/**
 * The header that authenticates to a Cloudflare AI Gateway, apart from any provider key in the request. Empty
 * for every other endpoint, so a gateway token is never sent anywhere but Cloudflare.
 */
export function cloudflareGatewayHeaders(options: {
	baseUrl?: string | null
	gatewayToken?: string | null
}): Record<string, string> {
	if (!options.gatewayToken || !parseCloudflareGatewayUrl(options.baseUrl)) return {}
	return { 'cf-aig-authorization': `Bearer ${options.gatewayToken}` }
}
