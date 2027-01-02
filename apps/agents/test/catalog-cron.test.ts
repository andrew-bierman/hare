// The cron is the only caller that reads the AI Gateway's models; hare-web's readers refresh Workers AI alone.
import { createExecutionContext, createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it, vi } from 'vitest'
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

it('keeps stored gateway models and stores custom provider models when the public gateway list fails', async () => {
	const scheduledTime = Date.now()
	const storedGateway = 'anthropic/claude-stored-cron-test'
	const customGateway = 'custom-minimax/abab6.5s-chat'
	await env.DB.prepare(
		'insert or replace into model_catalog (id, kind, source, label, fetched_at) values (?, ?, ?, ?, ?)',
	)
		.bind(storedGateway, 'chat', 'gateway', 'stored', scheduledTime - 60_000)
		.run()
	const originalFetch = globalThis.fetch
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith('/gateways/hare/models'))
			return Response.json({ success: false }, { status: 404 })
		if (url.includes('/custom-providers/costs')) {
			return Response.json({
				success: true,
				result: [
					{
						account_provider_id: 'prov-1',
						model: 'abab6.5s-chat',
						cost_in: 0.0000003,
						cost_out: 0.0000012,
					},
				],
			})
		}
		if (url.includes('/custom-providers')) {
			return Response.json({
				success: true,
				result: [{ id: 'prov-1', name: 'MiniMax', slug: 'minimax', enable: true }],
			})
		}
		return Response.json({ success: true, result: [] })
	}) as typeof fetch
	try {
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
		const rows = await env.DB.prepare(
			'select id, source from model_catalog where id in (?, ?) order by id',
		)
			.bind(storedGateway, customGateway)
			.all<{ id: string; source: string }>()
		expect(rows.results).toEqual([
			{ id: storedGateway, source: 'gateway' },
			{ id: customGateway, source: 'gateway' },
		])
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('catalog request failed with status 404'),
		)
	} finally {
		globalThis.fetch = originalFetch
		warn.mockRestore()
	}
})

it.each([
	{ failing: '/gateways/hare/models', kept: ['anthropic/stored-public'] },
	{ failing: '/custom-providers?', kept: ['custom-minimax/removed'] },
	{ failing: '/custom-providers/costs?', kept: ['custom-minimax/removed'] },
])(
	'removes only the stored models of the listings that succeed when $failing fails',
	async (row) => {
		const scheduledTime = Date.now()
		const stored = ['anthropic/stored-public', 'custom-minimax/removed']
		await env.DB.batch(
			stored.map((id) =>
				env.DB.prepare(
					'insert or replace into model_catalog (id, kind, source, label, fetched_at) values (?, ?, ?, ?, ?)',
				).bind(id, 'chat', 'gateway', 'stored', scheduledTime - 60_000),
			),
		)
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input) =>
				new Request(input).url.includes(row.failing)
					? Response.json({ success: false }, { status: 404 })
					: Response.json({ success: true, result: [] }),
			)
		try {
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
			const rows = await env.DB.prepare('select id from model_catalog where id in (?, ?)')
				.bind(...stored)
				.all<{ id: string }>()
			expect(rows.results.map((r) => r.id)).toEqual(row.kept)
		} finally {
			fetchSpy.mockRestore()
			warn.mockRestore()
		}
	},
)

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
