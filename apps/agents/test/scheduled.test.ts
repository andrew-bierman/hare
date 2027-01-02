// The hourly cron: gateway costs counted against the ledger, and steps that do not depend on each other.
import { createExecutionContext, createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { reconcileLastHour } from '../src/reconcile'
import { HareAgents } from '../src/server'
import { seedBillingOrg, seedOrg } from './helpers'
import { captureLogs, outsideError } from './outside-error'

const HOUR = 3_600_000
/** A cron time whose window, the full hour before it, covers what a test just posted to the ledger. */
const nextHour = () => Date.now() + HOUR

beforeAll(() => seedOrg())
afterEach(() => vi.restoreAllMocks())

describe('reconcileLastHour', () => {
	it('leaves out what an organization spent on its own provider key', async () => {
		const orgId = await seedBillingOrg({ balance: 1_000 })
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			Response.json({
				data: {
					viewer: {
						accounts: [
							{
								aiGatewayRequestsAdaptiveGroups: [
									{ sum: { cost: 5 }, dimensions: { org: orgId, credential: 'byok' } },
								],
							},
						],
					},
				},
			}),
		)
		const results = await reconcileLastHour(
			{ ...env, CF_ACCOUNT_ID: 'account', CF_ANALYTICS_TOKEN: 'token' },
			nextHour(),
		)
		expect(String(fetchSpy.mock.calls[0]?.[1]?.body)).toContain('credential')
		expect(results.find((r) => r.organizationId === orgId)).toMatchObject({
			gatewayMicroUsd: 0,
			status: 'ok',
		})
	})
})

describe('scheduled', () => {
	it('still reconciles and prunes when the catalog step fails, then reports the failure', async () => {
		const logs = captureLogs()
		const orgId = await seedBillingOrg({ balance: 1_000 })
		const scheduledTime = nextHour()
		let failed = false
		const DB = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'prepare')
					return (sql: string) => {
						if (!failed && sql.includes('model_catalog')) {
							failed = true
							throw outsideError()
						}
						return target.prepare(sql)
					}
				const value = Reflect.get(target, prop)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const worker = new HareAgents(createExecutionContext(), {
			...env,
			DB,
			AI_GATEWAY_ID: undefined,
		} as never)
		await expect(
			worker.scheduled(
				createScheduledController({ scheduledTime: new Date(scheduledTime), cron: '5 * * * *' }),
			),
		).rejects.toThrow('Scheduled work failed')
		logs.restore()
		expect(logs.line('Cron step catalog failed')[1]).toMatchObject({
			messageLength: expect.any(Number),
		})
		expect(failed).toBe(true)
		const run = await env.DB.prepare(
			'select window_end as windowEnd from reconcile_runs where organization_id = ?',
		)
			.bind(orgId)
			.first<{ windowEnd: number }>()
		expect(run?.windowEnd).toBe(Math.floor(scheduledTime / HOUR) * HOUR)
	})
})
