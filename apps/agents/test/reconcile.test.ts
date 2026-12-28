import { estimateToMicroUsd } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import { type AnalyticsSecrets, gatewayCostsByOrg } from '../src/reconcile'

const secrets: AnalyticsSecrets = { CF_ACCOUNT_ID: 'acct-1', CF_ANALYTICS_TOKEN: 'token-1' }
const start = new Date('2026-01-01T00:00:00.000Z')
const end = new Date('2026-01-01T01:00:00.000Z')

function send(body: unknown, status = 200): typeof fetch {
	return (async () =>
		new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json' },
		})) as unknown as typeof fetch
}

function costs(options: { secrets?: AnalyticsSecrets; fetch: typeof fetch }) {
	return gatewayCostsByOrg({
		secrets: options.secrets ?? secrets,
		gatewayId: 'hare-gateway',
		start,
		end,
		fetch: options.fetch,
	})
}

const accounts = (groups: unknown[]) => ({
	data: { viewer: { accounts: [{ aiGatewayRequestsAdaptiveGroups: groups }] } },
})

describe('gatewayCostsByOrg', () => {
	it('should return null when the analytics secrets are not set', async () => {
		expect(await costs({ secrets: {}, fetch: send(accounts([])) })).toBeNull()
	})

	it('should sum each org, leaving out requests on the org own key', async () => {
		const result = await costs({
			fetch: send(
				accounts([
					{ sum: { cost: 1.5 }, dimensions: { org: 'org-1', credential: 'credits' } },
					{ sum: { cost: 0.25 }, dimensions: { org: 'org-1' } },
					{ sum: { cost: 9 }, dimensions: { org: 'org-1', credential: 'byok' } },
					{ sum: { cost: 4 }, dimensions: { org: 'org-2' } },
					{ sum: { cost: 2 }, dimensions: { credential: 'credits' } },
				]),
			),
		})
		expect([...(result ?? [])]).toEqual([
			['org-1', estimateToMicroUsd(1.75)],
			['org-2', estimateToMicroUsd(4)],
		])
	})

	it('should read an account the token cannot see as an error, not as zero cost', async () => {
		await expect(costs({ fetch: send({ data: { viewer: { accounts: [] } } }) })).rejects.toThrow(
			/not visible/,
		)
		await expect(costs({ fetch: send({ data: { viewer: {} } }) })).rejects.toThrow(/not visible/)
	})

	it('should throw on GraphQL errors and on an HTTP failure', async () => {
		await expect(costs({ fetch: send({ errors: [{ message: 'bad token' }] }) })).rejects.toThrow(
			/bad token/,
		)
		await expect(costs({ fetch: send({ errors: [{ message: 'nope' }] }, 502) })).rejects.toThrow(
			/GraphQL 502/,
		)
	})
})
