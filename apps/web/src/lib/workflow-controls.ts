import { BotIcon, ClockIcon, UserCheckIcon } from 'lucide-react'
import type { WorkflowCondition, WorkflowStepType } from '@/lib/workflow-edit'

export function firstMessage(errors: readonly unknown[]): string | null {
	const [first] = errors
	return typeof first === 'string' ? first : null
}

/**
 * Checks the form again after writing a value no mounted field owns, such as a whole workflow: the form itself
 * only does that for fields. Problems then appear and clear as they do while typing.
 */
export const revalidate = (form: { validate: (cause: 'change') => unknown }) =>
	void form.validate('change')

export const STEP_TYPES = {
	agent: { label: 'Agent', add: 'Ask an agent', icon: BotIcon },
	approval: { label: 'Approval', add: 'Wait for approval', icon: UserCheckIcon },
	sleep: { label: 'Wait', add: 'Wait a while', icon: ClockIcon },
} as const satisfies Record<WorkflowStepType, { label: string; add: string; icon: typeof BotIcon }>

const CONDITION_SUMMARY_VERBS: Record<WorkflowCondition['op'], string> = {
	equals: 'equals',
	not_equals: 'does not equal',
	contains: 'contains',
	exists: 'is present',
}

export interface WorkflowConditionSummary {
	readonly target: string
	readonly verb: string
	readonly valueDisplay: string | null
	readonly valueKind: 'string' | 'number' | 'boolean' | 'null' | null
	readonly sentence: string
}

/** Builds a clear, type-annotated human summary of when a conditional workflow step will run. */
export function formatWorkflowConditionSummary(when: WorkflowCondition): WorkflowConditionSummary {
	const path = when.path?.trim()
	const target = path ? `${when.step}.${path}` : `${when.step} reply`
	const verb = CONDITION_SUMMARY_VERBS[when.op]
	if (when.op === 'exists') {
		return {
			target,
			verb,
			valueDisplay: null,
			valueKind: null,
			sentence: `Runs only when ${target} ${verb}.`,
		}
	}
	const val = when.value
	const valueKind: WorkflowConditionSummary['valueKind'] =
		val === null
			? 'null'
			: typeof val === 'number'
				? 'number'
				: typeof val === 'boolean'
					? 'boolean'
					: 'string'
	const valueDisplay = valueKind === 'string' ? JSON.stringify(String(val ?? '')) : String(val)
	return {
		target,
		verb,
		valueDisplay,
		valueKind,
		sentence: `Runs only when ${target} ${verb} ${valueDisplay}.`,
	}
}
