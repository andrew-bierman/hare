import { WorkerEntrypoint } from 'cloudflare:workers'
import { createDb, ensureFreshCatalog, pruneWebhookDeliveries } from '@hare/data'
import { fetchCatalog, fetchGatewayCatalog, WEBHOOK_REPLAY_RETENTION_MS } from '@hare/kit'
import { routeAgentRequest } from 'agents'
import { authorize } from './authorize'
import { resolveGatewayId } from './gateway'
import { type AnalyticsSecrets, reconcileLastHour } from './reconcile'
import { executeAgentRun, type RunAgentRpcInput, type RunAgentRpcResponse } from './runs'
import {
	executeSendTestPush,
	type SendTestPushRpcInput,
	type SendTestPushRpcResponse,
} from './push'
import { handleWebhookRequest, type WebhookSecrets } from './webhooks'

export { HareChat } from './hare-chat'

/** Hourly ledger reconcile; the other cron refreshes the model catalog. Must match wrangler.jsonc. */
const RECONCILE_CRON = '5 * * * *'

/**
 * Refreshes the catalog when it is empty or stale; readers in hare-web also refresh it on demand.
 * Includes the named AI Gateway's live models when `AI_GATEWAY_ID`, `CF_ACCOUNT_ID`, and
 * `CF_ANALYTICS_TOKEN` are configured; a failed gateway fetch keeps the last good gateway rows.
 */
function refreshModels(env: Env & AnalyticsSecrets, now: Date) {
	return ensureFreshCatalog(
		createDb(env.DB),
		async () => {
			const workers = await fetchCatalog(env.AI)
			const gatewayId = resolveGatewayId(env)
			if (!gatewayId || !env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) return workers
			try {
				const gatewayModels = await fetchGatewayCatalog({
					accountId: env.CF_ACCOUNT_ID,
					apiToken: env.CF_ANALYTICS_TOKEN,
					gatewayId,
				})
				return { ...workers, gatewayModels }
			} catch (error) {
				console.error('AI Gateway catalog refresh failed; keeping last good gateway models', error)
				return workers
			}
		},
		{ now },
	)
}

export class HareAgents extends WorkerEntrypoint<Env & AnalyticsSecrets & WebhookSecrets> {
	override async fetch(request: Request): Promise<Response> {
		const webhookResponse = await handleWebhookRequest(request, this.env)
		if (webhookResponse) return webhookResponse
		const guard = (req: Request, route: { className: string; name: string }) =>
			authorize(req, route, this.env)
		return (
			(await routeAgentRequest(request, this.env, {
				onBeforeConnect: guard,
				onBeforeRequest: guard,
			})) ?? new Response('Not found', { status: 404 })
		)
	}

	override async scheduled(controller: ScheduledController): Promise<void> {
		const now = new Date(controller.scheduledTime)
		await refreshModels(this.env, now)
		if (controller.cron === RECONCILE_CRON) {
			await reconcileLastHour(this.env, controller.scheduledTime)
			await pruneWebhookDeliveries(
				createDb(this.env.DB),
				new Date(controller.scheduledTime - WEBHOOK_REPLAY_RETENTION_MS),
			)
		}
	}

	/** Workers RPC entrypoint for hare-web's `HARE_AGENTS` service binding (unreachable over HTTP). */
	runAgent(input: RunAgentRpcInput): Promise<RunAgentRpcResponse> {
		return executeAgentRun(input, this.env)
	}

	/**
	 * Workers RPC entrypoint for one test notification. hare-agents holds the VAPID private key,
	 * so hare-web asks it to deliver to the subscriptions it picked.
	 */
	sendTestPush(input: SendTestPushRpcInput): Promise<SendTestPushRpcResponse> {
		return executeSendTestPush(input, this.env)
	}
}

export default HareAgents
