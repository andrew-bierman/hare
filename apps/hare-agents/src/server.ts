import { createDb, ensureFreshCatalog } from '@hare/data'
import { fetchCatalog } from '@hare/kit'
import { routeAgentRequest } from 'agents'
import { authorize } from './authorize'
import { type AnalyticsSecrets, reconcileLastHour } from './reconcile'

export { HareChat } from './hare-chat'

/** Hourly ledger reconcile; the other cron refreshes the model catalog. Must match wrangler.jsonc. */
const RECONCILE_CRON = '5 * * * *'

/** Refreshes the catalog when it is empty or stale; readers in hare-web also refresh it on demand. */
function refreshModels(env: Env, now: Date) {
	return ensureFreshCatalog(createDb(env.DB), () => fetchCatalog(env.AI), { now })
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
		await refreshModels(env, now)
		if (controller.cron === RECONCILE_CRON) await reconcileLastHour(env, controller.scheduledTime)
	},
} satisfies ExportedHandler<Env & AnalyticsSecrets>
