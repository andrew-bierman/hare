import { WorkerEntrypoint } from 'cloudflare:workers'
import { createDb, ensureFreshCatalog, pruneWebhookDeliveries, pruneWorkflowRuns } from '@hare/data'
import { fetchCatalog, fetchGatewayCatalog, WEBHOOK_REPLAY_RETENTION_MS } from '@hare/kit'
import { routeAgentRequest } from 'agents'
import { authorize } from './authorize'
import { resolveGatewayId } from './gateway'
import {
	type McpConnectionsRpcInput,
	type McpConnectionsRpcResponse,
	readMcpConnections,
} from './mcp'
import { type AnalyticsSecrets, reconcileLastHour } from './reconcile'
import { executeAgentRun, type RunAgentRpcInput, type RunAgentRpcResponse } from './runs'
import { handleWebhookRequest, type WebhookSecrets } from './webhooks'
import {
	type AnswerWorkflowApprovalRpcInput,
	answerWorkflowApproval,
	getWorkflow,
	type StartWorkflowRpcInput,
	startWorkflow,
	terminateWorkflow,
	WORKFLOW_RUN_RETENTION_MS,
	type WorkflowRpcResponse,
	type WorkflowRunRpcInput,
} from './workflows'

/** Codemode keeps each agent's code runs in a facet of this class, found by its export name. */
export { CodemodeRuntime } from '@cloudflare/codemode'
export { AgentWorkflow } from './agent-workflow'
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
		const failures: unknown[] = []
		// Each step runs whatever the others did: a missed hour is never reconciled later.
		const step = async (name: string, run: () => Promise<unknown>) => {
			try {
				await run()
			} catch (error) {
				console.error(`Cron step ${name} failed`, error)
				failures.push(error)
			}
		}
		await step('catalog', () => refreshModels(this.env, now))
		if (controller.cron === RECONCILE_CRON) {
			await step('reconcile', () => reconcileLastHour(this.env, controller.scheduledTime))
			await step('webhook prune', () =>
				pruneWebhookDeliveries(
					createDb(this.env.DB),
					new Date(controller.scheduledTime - WEBHOOK_REPLAY_RETENTION_MS),
				),
			)
			await step('workflow prune', () =>
				pruneWorkflowRuns(
					createDb(this.env.DB),
					new Date(controller.scheduledTime - WORKFLOW_RUN_RETENTION_MS),
				),
			)
		}
		if (failures.length > 0) throw new AggregateError(failures, 'Scheduled work failed')
	}

	/** Workers RPC entrypoint for hare-web's `HARE_AGENTS` service binding (unreachable over HTTP). */
	runAgent(input: RunAgentRpcInput): Promise<RunAgentRpcResponse> {
		return executeAgentRun(input, this.env)
	}

	/** Workers RPC entrypoint: one member's MCP connection states (unreachable over HTTP). */
	getMcpConnections(input: McpConnectionsRpcInput): Promise<McpConnectionsRpcResponse> {
		return readMcpConnections(input, this.env)
	}

	/** Workers RPC entrypoint: starts a durable multi-step run of one agent (unreachable over HTTP). */
	startWorkflow(input: StartWorkflowRpcInput): Promise<WorkflowRpcResponse> {
		return startWorkflow(input, this.env)
	}

	/** Workers RPC entrypoint: a run's progress and step results (unreachable over HTTP). */
	getWorkflow(input: WorkflowRunRpcInput): Promise<WorkflowRpcResponse> {
		return getWorkflow(input, this.env)
	}

	/** Workers RPC entrypoint: approves or rejects the step a run is waiting on (unreachable over HTTP). */
	answerWorkflowApproval(input: AnswerWorkflowApprovalRpcInput): Promise<WorkflowRpcResponse> {
		return answerWorkflowApproval(input, this.env)
	}

	/** Workers RPC entrypoint: stops a run before its next step (unreachable over HTTP). */
	terminateWorkflow(input: WorkflowRunRpcInput): Promise<WorkflowRpcResponse> {
		return terminateWorkflow(input, this.env)
	}
}

export default HareAgents
