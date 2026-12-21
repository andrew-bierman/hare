import { createDb, ensureFreshCatalog, pruneWebhookDeliveries } from '@hare/data'
import { fetchCatalog, WEBHOOK_REPLAY_RETENTION_MS } from '@hare/kit'
import { routeAgentRequest } from 'agents'
import { authorize } from './authorize'
import { type AnalyticsSecrets, reconcileLastHour } from './reconcile'
import { handleWebhookRequest, type WebhookSecrets } from './webhooks'

export { HareChat } from './hare-chat'

/** Hourly ledger reconcile; the other cron refreshes the model catalog. Must match wrangler.jsonc. */
const RECONCILE_CRON = '5 * * * *'

/** Refreshes the catalog when it is empty or stale; readers in hare-web also refresh it on demand. */
function refreshModels(env: Env, now: Date) {
	return ensureFreshCatalog(createDb(env.DB), () => fetchCatalog(env.AI), { now })
}

export default {
	async fetch(request, env) {
		const webhookResponse = await handleWebhookRequest(request, env)
		if (webhookResponse) return webhookResponse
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
		if (controller.cron === RECONCILE_CRON) {
			await reconcileLastHour(env, controller.scheduledTime)
			await pruneWebhookDeliveries(
				createDb(env.DB),
				new Date(controller.scheduledTime - WEBHOOK_REPLAY_RETENTION_MS),
			)
		}
	},
} satisfies ExportedHandler<Env & AnalyticsSecrets & WebhookSecrets>
