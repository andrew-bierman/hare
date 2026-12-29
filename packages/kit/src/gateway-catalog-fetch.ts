import type { CatalogModel } from './catalog'
import {
	customProviderModels,
	type GatewayCustomProvider,
	type GatewayCustomProviderPrice,
	parseGatewayCatalog,
	parseGatewayCustomProviderCosts,
	parseGatewayCustomProviders,
	resultList,
	withCustomProviderModels,
} from './gateway-catalog'

/** Custom providers and pricing rules per page; the API caps `per_page` at 100. */
const CUSTOM_PROVIDER_PAGE_SIZE = 100
/** A guard against a listing that never stops paging. */
const MAX_CUSTOM_PROVIDER_PAGES = 10

/** A failed account-scoped AI Gateway listing; carries only the status, never a body or token. */
class GatewayListingError extends Error {
	constructor(
		name: string,
		readonly status: number,
	) {
		super(`AI Gateway ${name} request failed with status ${status}`)
	}
}

/** Every page of an account-scoped AI Gateway listing, or a throw naming the failed request. */
async function fetchGatewayListing(options: {
	url: string
	name: string
	apiToken: string
	send: typeof fetch
}): Promise<unknown[]> {
	const list: unknown[] = []
	for (let page = 1; page <= MAX_CUSTOM_PROVIDER_PAGES; page++) {
		const res = await options.send(
			`${options.url}?enable=true&per_page=${CUSTOM_PROVIDER_PAGE_SIZE}&page=${page}`,
			{ headers: { authorization: `Bearer ${options.apiToken}` } },
		)
		if (!res.ok) {
			throw new GatewayListingError(options.name, res.status)
		}
		const batch = resultList(await res.json())
		list.push(...batch)
		if (batch.length < CUSTOM_PROVIDER_PAGE_SIZE) break
	}
	return list
}

/**
 * The account's enabled AI Gateway custom providers. Throws on a failed request,
 * so a token without AI Gateway read permission is reported rather than silently
 * leaving custom provider models out of the catalog.
 */
export async function fetchGatewayCustomProviders(options: {
	accountId: string
	apiToken: string
	fetch?: typeof fetch
}): Promise<GatewayCustomProvider[]> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai-gateway/custom-providers`
	const list = await fetchGatewayListing({
		url,
		name: 'custom providers',
		apiToken: options.apiToken,
		send: options.fetch ?? fetch,
	})
	return parseGatewayCustomProviders(list)
}

/** The account's enabled AI Gateway custom provider pricing rules, in dollars per token. */
export async function fetchGatewayCustomProviderCosts(options: {
	accountId: string
	apiToken: string
	fetch?: typeof fetch
}): Promise<GatewayCustomProviderPrice[]> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai-gateway/custom-providers/costs`
	const list = await fetchGatewayListing({
		url,
		name: 'custom provider pricing rules',
		apiToken: options.apiToken,
		send: options.fetch ?? fetch,
	})
	return parseGatewayCustomProviderCosts(list)
}

/** Runs an optional custom provider listing, logging only its status when it fails. */
async function optionalGatewayListing<T>(options: {
	name: string
	load: () => Promise<T>
	fallback: T
}): Promise<T> {
	try {
		return await options.load()
	} catch (error) {
		const status = error instanceof GatewayListingError ? ` with status ${error.status}` : ''
		console.warn(
			`AI Gateway ${options.name} request failed${status}; continuing without custom provider models`,
		)
		return options.fallback
	}
}

/**
 * Fetches live chat models for a single named AI Gateway: the gateway's catalog
 * models, plus the account's custom provider models, which the catalog endpoints
 * do not list because they publish only public models. Refuses blank or `default`
 * gateway ids so the catch-all gateway is never queried. Throws only when the
 * gateway catalog request fails, so the caller keeps its last good gateway models
 * and logs why; a failed custom provider listing logs its status and contributes
 * no custom models while the public gateway catalog still refreshes.
 */
export async function fetchGatewayCatalog(options: {
	accountId: string
	apiToken: string
	gatewayId: string
	fetch?: typeof fetch
}): Promise<CatalogModel[]> {
	const gatewayId = options.gatewayId.trim()
	if (!gatewayId || gatewayId.toLowerCase() === 'default') {
		throw new RangeError('AI Gateway id must be a named gateway, never "default".')
	}
	const send = options.fetch ?? fetch
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/ai-gateway/gateways/${encodeURIComponent(gatewayId)}/models`
	const [catalog, providers, costs] = await Promise.all([
		send(url, { headers: { authorization: `Bearer ${options.apiToken}` } }).then(async (res) => {
			if (!res.ok) {
				throw new Error(`AI Gateway catalog request failed with status ${res.status}`)
			}
			return parseGatewayCatalog(await res.json())
		}),
		optionalGatewayListing({
			name: 'custom providers',
			load: () =>
				fetchGatewayCustomProviders({
					accountId: options.accountId,
					apiToken: options.apiToken,
					fetch: send,
				}),
			fallback: [] as GatewayCustomProvider[],
		}),
		optionalGatewayListing({
			name: 'custom provider pricing rules',
			load: () =>
				fetchGatewayCustomProviderCosts({
					accountId: options.accountId,
					apiToken: options.apiToken,
					fetch: send,
				}),
			fallback: [] as GatewayCustomProviderPrice[],
		}),
	])
	return withCustomProviderModels(catalog, customProviderModels({ providers, prices: costs }))
}

/**
 * Every text-generation and speech model. Throws on a failed or empty answer,
 * so the caller keeps its last good catalog and notes the error.
 */
