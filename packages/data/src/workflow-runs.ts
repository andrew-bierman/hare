// Data access helpers for durable agent workflow runs. Every write is conditional on the run's current
// status, so a finished or terminated run never changes again, whatever a replayed step does.
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm'
import type { Db } from './index'
import { workflowRunStatuses, workflowRuns } from './schema'

export type WorkflowRunStatus = (typeof workflowRunStatuses)[number]
export type WorkflowRunRow = typeof workflowRuns.$inferSelect

const ACTIVE = ['queued', 'running', 'sleeping', 'waiting'] as const satisfies WorkflowRunStatus[]
const PRUNABLE = workflowRunStatuses.filter((s) => s === 'queued' || !isActiveWorkflowStatus(s))

export function isActiveWorkflowStatus(status: WorkflowRunStatus): boolean {
	return (ACTIVE as readonly WorkflowRunStatus[]).includes(status)
}

/** Records a new run. Returns `false`, changing nothing, when the id is already taken. */
export async function insertWorkflowRun(
	db: Db,
	run: { id: string; organizationId: string; agentId: string; userId: string; steps: unknown },
): Promise<boolean> {
	const inserted = await db
		.insert(workflowRuns)
		.values({ ...run, results: [] })
		.onConflictDoNothing()
		.returning({ id: workflowRuns.id })
	return inserted.length > 0
}

export async function getWorkflowRun(db: Db, id: string): Promise<WorkflowRunRow | null> {
	const [row] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, id)).limit(1)
	return row ?? null
}

/** Updates a run that has not finished. Returns `false` when it has, or no longer exists. */
export async function updateActiveWorkflowRun(
	db: Db,
	options: {
		id: string
		set: Partial<
			Pick<WorkflowRunRow, 'status' | 'currentStepId' | 'results' | 'error' | 'approvalAnswer'>
		>
	},
): Promise<boolean> {
	const updated = await db
		.update(workflowRuns)
		.set(options.set)
		.where(and(eq(workflowRuns.id, options.id), inArray(workflowRuns.status, [...ACTIVE])))
		.returning({ id: workflowRuns.id })
	return updated.length > 0
}

/**
 * Records the answer to the pending approval `stepId`. Repeating the same answer succeeds; `false` when the
 * approval is not pending or was given the other answer.
 */
export async function claimWorkflowApproval(
	db: Db,
	options: { id: string; stepId: string; approved: boolean },
): Promise<boolean> {
	const claimed = await db
		.update(workflowRuns)
		.set({ approvalAnswer: options.approved })
		.where(
			and(
				eq(workflowRuns.id, options.id),
				eq(workflowRuns.status, 'waiting'),
				eq(workflowRuns.currentStepId, options.stepId),
				or(isNull(workflowRuns.approvalAnswer), eq(workflowRuns.approvalAnswer, options.approved)),
			),
		)
		.returning({ id: workflowRuns.id })
	return claimed.length > 0
}

/** Deletes runs that finished, or were recorded but never started, before `olderThan`. */
export async function pruneWorkflowRuns(db: Db, olderThan: Date): Promise<void> {
	await db
		.delete(workflowRuns)
		.where(and(inArray(workflowRuns.status, PRUNABLE), lt(workflowRuns.updatedAt, olderThan)))
}
