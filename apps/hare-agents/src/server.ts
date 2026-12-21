import { catalogFetchedAt, createDb, refreshCatalog } from '@hare/data'
import { fetchCatalog } from '@hare/kit'
import { routeAgentRequest } from 'agents'
import { authorize } from './authorize'
import { type AnalyticsSecrets, reconcileLastHour } from './reconcile'

export { HareChat } from './hare-chat'

/** Hourly ledger reconcile; the other cron refreshes the model catalog. Must match wrangler.jsonc. */
const RECONCILE_CRON = '5 * * * *'
/** The hourly run also refreshes a catalog this old or empty, so a fresh database never waits for the 6-hour cron. */
const CATALOG_MAX_AGE_MS = 6 * 60 * 60 * 1000

async function refreshModels(env: Env, now: Date) {
	const fetched = await fetchCatalog(env.AI)
	await refreshCatalog(createDb(env.DB), fetched, now)
}

export default {
	async fetch(request, env) {
		const guard = (req: Request, route: { className: string; name: string }) =>
			authorize(req, route, env)
		return (
			(await routeAgentRequest(request, env, {
				onBeforeConnect: guard,
				onBeforeRequest: guard,
			})) ?? new Response('Not found', { status: 404 })
		)
	},
	async scheduled(controller, env) {
		const now = new Date(controller.scheduledTime)
		if (controller.cron === RECONCILE_CRON) {
			const fetchedAt = await catalogFetchedAt(createDb(env.DB))
			if (!fetchedAt || now.getTime() - fetchedAt.getTime() > CATALOG_MAX_AGE_MS)
				await refreshModels(env, now)
			await reconcileLastHour(env, controller.scheduledTime)
			return
		}
		await refreshModels(env, now)
	},
} satisfies ExportedHandler<Env & AnalyticsSecrets>
