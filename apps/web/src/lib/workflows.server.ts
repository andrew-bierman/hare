// Shared service-binding workflow runner used by both `/api/v1` and `/mcp` via Workers RPC.
import { env } from 'cloudflare:workers'
import { OperationError, type WorkflowRunner } from '@hare/core'
import { type WorkflowRpcResponse, WorkflowRunSummary, WorkflowRunView } from '@hare/definition'
import { z } from 'zod'

/** Awaits a reply and parses it. A crash is logged here, since MCP shows a thrown error's message to the caller. */
async function unwrap<T>(options: {
	reply: Promise<WorkflowRpcResponse<T>>
	schema: z.ZodType<T>
}): Promise<T> {
	const { reply, schema } = options
	try {
		const response = await reply
		if (!response.ok) throw new OperationError(response.status, response.message)
		return schema.parse(JSON.parse(response.resultJson))
	} catch (error) {
		if (error instanceof OperationError) throw error
		console.error('Workflow request failed', error)
		throw new Error('The workflow request failed.', { cause: error })
	}
}

const WorkflowRunSummaryList = z.array(WorkflowRunSummary)

const runView = (reply: Promise<WorkflowRpcResponse<WorkflowRunView>>) =>
	unwrap({ reply, schema: WorkflowRunView })

export const workflowsViaBinding: WorkflowRunner = {
	start: (input) => runView(env.HARE_AGENTS.startWorkflowRun(input)),
	list: (input) =>
		unwrap({
			reply: env.HARE_AGENTS.listWorkflowRuns(input),
			schema: WorkflowRunSummaryList,
		}),
	get: (input) => runView(env.HARE_AGENTS.getWorkflowRun(input)),
	cancel: (input) => runView(env.HARE_AGENTS.cancelWorkflowRun(input)),
	decideApproval: (input) => runView(env.HARE_AGENTS.decideWorkflowApproval(input)),
}
