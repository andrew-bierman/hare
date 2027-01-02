import { WorkerEntrypoint } from 'cloudflare:workers'
import {
	archiveStaleAgentSkills,
	createDb,
	ensureFreshCatalog,
	pruneWebhookDeliveries,
	tidyAgentRuns,
} from '@hare/data'
import type {
	DecideWorkflowApprovalRpcInput,
	ListWorkflowRunsRpcInput,
	StartWorkflowRunRpcInput,
	WorkflowRpc,
	WorkflowRunRpcInput,
	TurnSubrequestBudget,
} from '@hare/definition'
import {
	fetchCatalog,
	fetchGatewayCatalog,
	parseSubrequestBudgetConfig,
	WEBHOOK_REPLAY_RETENTION_MS,
} from '@hare/kit'
import { routeAgentRequest } from 'agents'
import {
	destroyAgentInstancesRpc,
	destroyInstancesRpc,
	destroyOrphanedInstances,
	type DestroyInstancesRpcInput,
	type DestroyAgentInstancesRpcInput,
	type DestroyAgentInstancesRpcResponse,
} from './delete-agent'
import { authorize } from './authorize'
import { quietCodemodeLog } from './codemode-log'
import { describeError } from './describe-error'
import {
	deleteAgentFileRpc,
	type DeleteAgentFileRpcInput,
	type DeleteAgentFileRpcResponse,
	downloadAgentFileRpc,
	type DownloadAgentFileRpcInput,
	type DownloadAgentFileRpcResponse,
	listAgentFilesRpc,
	type ListAgentFilesRpcInput,
	type ListAgentFilesRpcResponse,
	uploadAgentFileRpc,
	type UploadAgentFileRpcInput,
	type UploadAgentFileRpcResponse,
} from './files'
import { resolveGatewayId } from './gateway'
import {
	type McpConnectionsRpcInput,
	type McpConnectionsRpcResponse,
	readMcpConnections,
} from './mcp'
import { type AnalyticsSecrets, reconcileLastHour } from './reconcile'
import { executeAgentRun, type RunAgentRpcInput, type RunAgentRpcResponse } from './runs'
import { handleWebhookRequest, type WebhookSecrets } from './webhooks'
import { workflowRpc } from './workflows/rpc'

quietCodemodeLog(console)

/** Codemode keeps each agent's code runs in a facet of this class, found by its export name. */
export { CodemodeRuntime } from '@cloudflare/codemode'
export { HareChat } from './hare-chat'
export { HareWorkflow } from './workflows/hare-workflow'

/** Hourly ledger reconcile; the other cron refreshes the model catalog. Must match wrangler.jsonc. */
const RECONCILE_CRON = '5 * * * *'

/**
 * Refreshes the catalog, however fresh it is: readers in hare-web refresh it on demand, but only from Workers
 * AI, so on a busy site a refresh that waited for a stale catalog would never read the gateway's models.
 * Includes the named AI Gateway's live models when `AI_GATEWAY_ID`, `CF_ACCOUNT_ID`, and
 * `CF_ANALYTICS_TOKEN` are configured; a failed gateway fetch keeps the last good gateway rows,
 * and a failed public or custom provider listing keeps the rows of that kind.
 */
function refreshModels(env: Env & AnalyticsSecrets, now: Date) {
	return ensureFreshCatalog(
		createDb(env.DB),
		async () => {
			const gatewayId = resolveGatewayId(env)
			const accountId = env.CF_ACCOUNT_ID
			const apiToken = env.CF_ANALYTICS_TOKEN
			if (!gatewayId || !accountId || !apiToken) {
				return fetchCatalog(env.AI)
			}
			const [workers, gateway] = await Promise.all([
				fetchCatalog(env.AI),
				(async () => {
					let gatewayModelsIncomplete = false
					let customProviderModelsIncomplete = false
					try {
						const gatewayModels = await fetchGatewayCatalog({
							accountId,
							apiToken,
							gatewayId,
							onPublicCatalogFailure: () => {
								gatewayModelsIncomplete = true
							},
							onCustomProviderFailure: () => {
								customProviderModelsIncomplete = true
							},
						})
						return { gatewayModels, gatewayModelsIncomplete, customProviderModelsIncomplete }
					} catch (error) {
						console.error(
							'AI Gateway catalog refresh failed; keeping last good gateway models',
							describeError(error),
						)
						return undefined
					}
				})(),
			])
			return { ...workers, ...gateway }
		},
		{ now, maxAgeMs: Number.NEGATIVE_INFINITY },
	)
}

export class HareAgents
	extends WorkerEntrypoint<Env & AnalyticsSecrets & WebhookSecrets>
	implements WorkflowRpc
{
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
		// Each step runs independently in parallel: a missed hour is never reconciled later.
		const step = async (name: string, run: () => Promise<unknown>) => {
			try {
				await run()
			} catch (error) {
				console.error(`Cron step ${name} failed`, describeError(error))
				failures.push(error)
			}
		}
		const tasks: Promise<void>[] = [step('catalog', () => refreshModels(this.env, now))]
		if (controller.cron === RECONCILE_CRON) {
			const db = createDb(this.env.DB)
			tasks.push(
				step('reconcile', () => reconcileLastHour(this.env, controller.scheduledTime)),
				step('webhook prune', () =>
					pruneWebhookDeliveries(
						db,
						new Date(controller.scheduledTime - WEBHOOK_REPLAY_RETENTION_MS),
					),
				),
				step('orphaned instances', () => destroyOrphanedInstances(this.env)),
				step('agent runs', () => tidyAgentRuns(db, controller.scheduledTime)),
				step('agent skills archive', () => archiveStaleAgentSkills(db, controller.scheduledTime)),
			)
		}
		await Promise.all(tasks)
		if (failures.length > 0) throw new AggregateError(failures, 'Scheduled work failed')
	}

	/** Workers RPC entrypoint for hare-web's `HARE_AGENTS` service binding (unreachable over HTTP). */
	runAgent(input: RunAgentRpcInput): Promise<RunAgentRpcResponse> {
		return executeAgentRun(input, this.env)
	}

	/** Workers RPC entrypoint: destroy every member's Durable Object instance for an agent. */
	destroyAgentInstances(
		input: DestroyAgentInstancesRpcInput,
	): Promise<DestroyAgentInstancesRpcResponse> {
		return destroyAgentInstancesRpc(input, this.env)
	}

	/** Workers RPC entrypoint: destroy named Durable Object instances, for account deletion. */
	destroyInstances(input: DestroyInstancesRpcInput): Promise<DestroyAgentInstancesRpcResponse> {
		return destroyInstancesRpc(input, this.env)
	}

	/** Workers RPC entrypoint: the per-turn subrequest budget, for hare-web's settings screens. */
	getSubrequestBudget(): TurnSubrequestBudget {
		return parseSubrequestBudgetConfig(
			this.env as Env & { HARE_SUBREQUEST_LIMIT?: string; HARE_SUBREQUEST_RESERVE?: string },
		)
	}

	/** Workers RPC entrypoint: one member's MCP connection states (unreachable over HTTP). */
	getMcpConnections(input: McpConnectionsRpcInput): Promise<McpConnectionsRpcResponse> {
		return readMcpConnections(input, this.env)
	}

	// Workers RPC entrypoints for one member's chat file attachments (unreachable over HTTP).

	uploadAgentFile(input: UploadAgentFileRpcInput): Promise<UploadAgentFileRpcResponse> {
		return uploadAgentFileRpc(input, this.env)
	}

	downloadAgentFile(input: DownloadAgentFileRpcInput): Promise<DownloadAgentFileRpcResponse> {
		return downloadAgentFileRpc(input, this.env)
	}

	listAgentFiles(input: ListAgentFilesRpcInput): Promise<ListAgentFilesRpcResponse> {
		return listAgentFilesRpc(input, this.env)
	}

	deleteAgentFile(input: DeleteAgentFileRpcInput): Promise<DeleteAgentFileRpcResponse> {
		return deleteAgentFileRpc(input, this.env)
	}

	// Workers RPC entrypoints for one member's workflow runs (unreachable over HTTP).

	startWorkflowRun(input: StartWorkflowRunRpcInput) {
		return workflowRpc(this.env).startWorkflowRun(input)
	}

	getWorkflowRun(input: WorkflowRunRpcInput) {
		return workflowRpc(this.env).getWorkflowRun(input)
	}

	listWorkflowRuns(input: ListWorkflowRunsRpcInput) {
		return workflowRpc(this.env).listWorkflowRuns(input)
	}

	cancelWorkflowRun(input: WorkflowRunRpcInput) {
		return workflowRpc(this.env).cancelWorkflowRun(input)
	}

	decideWorkflowApproval(input: DecideWorkflowApprovalRpcInput) {
		return workflowRpc(this.env).decideWorkflowApproval(input)
	}
}

export default HareAgents
