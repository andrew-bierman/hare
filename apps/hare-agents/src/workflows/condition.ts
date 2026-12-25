import type { WorkflowCondition } from '@hare/definition'
import { getPath, type StepValues } from './template'

function matchesText({ condition, text }: { condition: WorkflowCondition; text: string }): boolean {
	const actual = text.trim()
	if (condition.op === 'exists') return actual !== ''
	if (condition.value === undefined) return false
	const expected = String(condition.value).trim()
	if (condition.op === 'contains') return actual.includes(expected)
	return (actual === expected) === (condition.op === 'equals')
}

function matchesValue({
	condition,
	actual,
}: {
	condition: WorkflowCondition
	actual: unknown
}): boolean {
	if (condition.op === 'exists') return actual !== null
	const expected = condition.value
	if (expected === undefined) return false
	if (condition.op === 'contains') {
		if (typeof actual === 'string') return actual.includes(String(expected))
		return Array.isArray(actual) && actual.includes(expected)
	}
	return (actual === expected) === (condition.op === 'equals')
}

/** Whether a step's `when` holds. Always false, even for `not_equals`, unless the step it reads completed. */
export function conditionHolds({
	condition,
	steps,
}: {
	condition: WorkflowCondition
	steps: ReadonlyMap<string, StepValues>
}): boolean {
	const step = steps.get(condition.step)
	if (!step) return false
	if (condition.path === undefined) return matchesText({ condition, text: step.text })
	// A missing path reads as null, so `equals null` and `exists` are always opposites.
	const actual = getPath({ value: step.output, path: condition.path }) ?? null
	return matchesValue({ condition, actual })
}
