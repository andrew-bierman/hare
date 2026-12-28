import { BotIcon, ClockIcon, UserCheckIcon } from 'lucide-react'
import type { WorkflowStepType } from '@/lib/workflow-edit'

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
