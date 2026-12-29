// The cron is the only caller that reads the AI Gateway's models; hare-web's readers refresh Workers AI alone.
import { createExecutionContext, createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import models from '../../../packages/kit/test/fixtures/workers-ai-models.json'
import { HareAgents } from '../src/server'
import { seedOrg, serveFakes } from './helpers'

const GATEWAY_MODEL = 'anthropic/claude-cron-test'

beforeAll(() => seedOrg())

serveFakes([
	{
		origin: 'https://api.cloudflare.com',
		fetch: async (request) =>
			Response.json({
				success: true,
				result: new URL(request.url).pathname.endsWith('/gateways/hare/models')
					? [{ id: GATEWAY_MODEL, cost_in: 0.000003, cost_out: 0.000015 }]
					: [],
			}),
	},
])

it('should read gateway models even when a reader has just refreshed the catalog', async () => {
	const scheduledTime = Date.now()
	// A reader refreshed a moment after the cron was due, before the cron ran.
	await env.DB.prepare('update model_catalog set fetched_at = ?')
		.bind(scheduledTime + 1_000)
		.run()
	const worker = new HareAgents(createExecutionContext(), {
		...env,
		AI: {
			models: async ({ task }: { task?: string } = {}) =>
				(models as Array<{ task?: { name?: string } }>).filter((m) => m.task?.name === task),
		},
		AI_GATEWAY_ID: 'hare',
		CF_ACCOUNT_ID: 'account',
		CF_ANALYTICS_TOKEN: 'token',
	} as never)
	await worker.scheduled(
		createScheduledController({ scheduledTime: new Date(scheduledTime), cron: '0 */6 * * *' }),
	)
	const row = await env.DB.prepare('select source from model_catalog where id = ?')
		.bind(GATEWAY_MODEL)
		.first()
	expect(row).toEqual({ source: 'gateway' })
})

it('should fetch Workers AI and AI Gateway catalogs concurrently on scheduled refresh', async () => {
	const scheduledTime = Date.now()
	let workersStarted!: () => void
	let releaseWorkers!: () => void
	const workersGate = new Promise<void>((resolve) => {
		releaseWorkers = resolve
	})
	const workersReady = new Promise<void>((resolve) => {
		workersStarted = resolve
	})
	let gatewaySawConcurrentWorkers = false
	const originalFetch = globalThis.fetch
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		if (url.includes('/gateways/hare/models')) {
			await workersReady
			gatewaySawConcurrentWorkers = true
			releaseWorkers()
			return Response.json({
				success: true,
				result: [{ id: GATEWAY_MODEL, cost_in: 0.000003, cost_out: 0.000015 }],
			})
		}
		return originalFetch(input, init)
	}) as typeof fetch

	try {
		const worker = new HareAgents(createExecutionContext(), {
			...env,
			AI: {
				models: async ({ task }: { task?: string } = {}) => {
					workersStarted()
					await workersGate
					return (models as Array<{ task?: { name?: string } }>).filter(
						(m) => m.task?.name === task,
					)
				},
			},
			AI_GATEWAY_ID: 'hare',
			CF_ACCOUNT_ID: 'account',
			CF_ANALYTICS_TOKEN: 'token',
		} as never)
		await worker.scheduled(
			createScheduledController({ scheduledTime: new Date(scheduledTime), cron: '0 */6 * * *' }),
		)
		expect(gatewaySawConcurrentWorkers).toBe(true)
	} finally {
		globalThis.fetch = originalFetch
	}
})
