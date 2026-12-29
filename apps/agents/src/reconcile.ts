// The hourly reconcile (plan §6): the ledger's balance invariant, and its recorded model cost against AI
// Gateway's cost for the same window grouped by the `org` metadata key, through the GraphQL Analytics API.
import { createDb, reconcile } from '@hare/data'
import { estimateToMicroUsd } from '@hare/kit'
import { resolveGatewayId } from './gateway'

/** Secrets the gateway check needs; without them only the balance invariant runs. */
export interface AnalyticsSecrets {
	/** Account that owns the gateway. */
	CF_ACCOUNT_ID?: string
	/** API token with Account Analytics Read. */
	CF_ANALYTICS_TOKEN?: string
}

const QUERY = `query ($accountTag: string!, $gateway: string!, $start: Time!, $end: Time!) {
	viewer { accounts(filter: { accountTag: $accountTag }) {
		aiGatewayRequestsAdaptiveGroups(limit: 10000, filter: { gateway: $gateway, datetime_geq: $start, datetime_lt: $end }) {
			sum { cost } dimensions { org: metadataValue(key: "org") credential: metadataValue(key: "credential") }
		}
	} }
}`

/**
 * AI Gateway's cost (USD, parsed exactly to micro-USD) per org for [start, end), leaving out requests that
 * ran on an org's own provider key (`credential` metadata `byok`), or null when the secrets are
 * not set. Throws on an API error so the run records the gateway as unchecked.
 */
export async function gatewayCostsByOrg(options: {
	secrets: AnalyticsSecrets
	gatewayId: string
	start: Date
	end: Date
	fetch?: typeof fetch
}): Promise<Map<string, number> | null> {
	const { secrets, gatewayId, start, end, fetch: send = fetch } = options
	if (!secrets.CF_ACCOUNT_ID || !secrets.CF_ANALYTICS_TOKEN) return null
	const res = await send('https://api.cloudflare.com/client/v4/graphql', {
		method: 'POST',
		headers: {
			authorization: `Bearer ${secrets.CF_ANALYTICS_TOKEN}`,
			'content-type': 'application/json',
		},
		body: JSON.stringify({
			query: QUERY,
			variables: {
				accountTag: secrets.CF_ACCOUNT_ID,
				gateway: gatewayId,
				start: start.toISOString(),
				end: end.toISOString(),
			},
		}),
	})
	const raw = await res.text()
	type GraphqlBody = {
		data?: {
			viewer?: {
				accounts?: Array<{
					aiGatewayRequestsAdaptiveGroups?: Array<{
						sum?: { cost?: number }
						dimensions?: { org?: string; credential?: string }
					}>
				}>
			}
		}
		errors?: Array<{ message?: string }> | null
	}
	let body: GraphqlBody
	try {
		body = JSON.parse(raw) as GraphqlBody
	} catch {
		if (!res.ok) throw new Error(`GraphQL ${res.status}: ${raw.slice(0, 200)}`)
		throw new Error(`GraphQL ${res.status}: invalid JSON response`)
	}
	if (!res.ok || body?.errors?.length)
		throw new Error(
			`GraphQL ${res.status}: ${body?.errors?.map((e) => e.message).join('; ') ?? raw.slice(0, 200)}`,
		)
	const accounts = body?.data?.viewer?.accounts
	// An account the token cannot see comes back as no accounts at all, which is not the same as no traffic:
	// read as zero gateway cost, it would mark every org that spent anything as drifting.
	if (!accounts?.length)
		throw new Error('GraphQL: the analytics account is not visible to this token')
	const groups = accounts[0]?.aiGatewayRequestsAdaptiveGroups ?? []
	if (groups.length >= 10_000) throw new Error('GraphQL: adaptive groups limit (10000) reached')
	const costs = new Map<string, number>()
	for (const group of groups) {
		const org = group.dimensions?.org
		// Requests on an org's own provider key cost hare nothing and are booked at zero in the ledger.
		if (!org || group.dimensions?.credential === 'byok') continue
		costs.set(org, (costs.get(org) ?? 0) + estimateToMicroUsd(group.sum?.cost ?? 0))
	}
	return costs
}

/** Reconciles the full hour before `scheduledTime`. */
export async function reconcileLastHour(env: Env & AnalyticsSecrets, scheduledTime: number) {
	const hour = 3_600_000
	const windowEnd = new Date(Math.floor(scheduledTime / hour) * hour)
	const windowStart = new Date(windowEnd.getTime() - hour)
	const gatewayId = resolveGatewayId(env)
	return reconcile(createDb(env.DB), {
		windowStart,
		windowEnd,
		gatewayCosts: () =>
			gatewayId
				? gatewayCostsByOrg({
						secrets: env,
						gatewayId,
						start: windowStart,
						end: windowEnd,
					})
				: Promise.resolve(null),
	})
}
