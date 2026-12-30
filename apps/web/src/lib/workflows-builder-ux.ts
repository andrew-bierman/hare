// Pure UX & summary helpers for the workflow builder, BYOK key fleet, and new-agent dialog.
import { WORKFLOW_LIMITS } from '@hare/definition'
import type { OrgProviderKeyMetadata } from '@/lib/byok'
import { toWorkflowName, type Workflow, type WorkflowStepType } from '@/lib/workflow-edit'

export interface WorkflowsFleetSummary {
	total: number
	max: number
	totalSteps: number
	webhookCount: number
	approvalWorkflowCount: number
}

export interface WorkflowPipelinePreview {
	visibleSteps: ReadonlyArray<{ id: string; type: WorkflowStepType }>
	hiddenCount: number
	agentSteps: number
	approvalSteps: number
	sleepSteps: number
}

/** Single-pass capacity, step, webhook, and approval rollup for an agent's workflows. */
export function summarizeWorkflowsFleet(workflows: readonly Workflow[]): WorkflowsFleetSummary {
	let totalSteps = 0
	let webhookCount = 0
	let approvalWorkflowCount = 0

	for (const workflow of workflows) {
		totalSteps += workflow.steps.length
		if (workflow.triggers.webhook) webhookCount += 1
		if (workflow.steps.some((step) => step.type === 'approval')) {
			approvalWorkflowCount += 1
		}
	}

	return {
		total: workflows.length,
		max: WORKFLOW_LIMITS.workflowsPerAgent,
		totalSteps,
		webhookCount,
		approvalWorkflowCount,
	}
}

/** Compact step-chain preview and type breakdown for collapsed workflow cards. */
export function summarizeWorkflowPipeline(
	workflow: Pick<Workflow, 'steps'>,
	maxVisible = 4,
): WorkflowPipelinePreview {
	let agentSteps = 0
	let approvalSteps = 0
	let sleepSteps = 0
	const visibleSteps: Array<{ id: string; type: WorkflowStepType }> = []

	for (const step of workflow.steps) {
		if (step.type === 'agent') agentSteps += 1
		else if (step.type === 'approval') approvalSteps += 1
		else sleepSteps += 1
		if (visibleSteps.length < maxVisible) {
			visibleSteps.push({ id: step.id || step.type, type: step.type })
		}
	}

	return {
		visibleSteps,
		hiddenCount: Math.max(0, workflow.steps.length - visibleSteps.length),
		agentSteps,
		approvalSteps,
		sleepSteps,
	}
}

/**
 * Clones a workflow draft with a unique slug (`<name>-copy`, `<name>-copy-2`, …) and clears
 * `triggers.webhook` so duplicating a webhook-triggered workflow never creates a duplicate-webhook conflict.
 */
export function duplicateWorkflowDraft(
	source: Workflow,
	existing: readonly Pick<Workflow, 'name'>[],
): Workflow {
	const taken = new Set(existing.map((w) => w.name))
	const cleanBase = toWorkflowName(source.name || 'workflow').replace(/-+$/, '') || 'workflow'
	const copyBase = `${cleanBase.slice(0, 52)}-copy`
	let name = copyBase
	let suffix = 2
	while (taken.has(name)) {
		name = `${copyBase.slice(0, 58 - String(suffix).length)}-${suffix}`
		suffix += 1
	}

	return {
		...source,
		name,
		triggers: { ...source.triggers, webhook: false },
		steps: source.steps.map((step) => ({
			...step,
			needs: [...step.needs],
			...(step.when ? { when: { ...step.when } } : {}),
		})),
	}
}

export type ByokKeyFilter = 'all' | 'verified' | 'unverified' | 'gateway'

export interface ByokKeysSummary {
	total: number
	verified: number
	unverified: number
	gateway: number
}

/** Single-pass health and gateway breakdown across saved org BYOK keys. */
export function summarizeByokKeys(keys: readonly OrgProviderKeyMetadata[]): ByokKeysSummary {
	let verified = 0
	let gateway = 0
	for (const key of keys) {
		if (key.verifiedAt) verified += 1
		if (key.gatewayId || key.baseUrl) gateway += 1
	}
	return {
		total: keys.length,
		verified,
		unverified: keys.length - verified,
		gateway,
	}
}

/** Filters saved BYOK keys by health/gateway bucket and free-text query. */
export function filterByokKeys(
	keys: readonly OrgProviderKeyMetadata[],
	options: { filter: ByokKeyFilter; query: string },
): OrgProviderKeyMetadata[] {
	const q = options.query.trim().toLowerCase()
	return keys.filter((key) => {
		if (options.filter === 'verified' && !key.verifiedAt) return false
		if (options.filter === 'unverified' && key.verifiedAt) return false
		if (options.filter === 'gateway' && !key.gatewayId && !key.baseUrl) return false
		if (!q) return true
		return (
			key.provider.toLowerCase().includes(q) ||
			key.last4.toLowerCase().includes(q) ||
			(key.gatewayId?.toLowerCase().includes(q) ?? false) ||
			(key.baseUrl?.toLowerCase().includes(q) ?? false)
		)
	})
}
