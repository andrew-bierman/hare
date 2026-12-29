import { WORKFLOW_LIMITS, workflowTemplateRefs, type WorkflowTemplateRef } from '@hare/definition'

/** What a completed step exposes to templates and conditions. */
export interface StepValues {
	text: string
	output: unknown
}

export interface TemplateScope {
	input: string
	/** Completed steps only: a skipped or failed step has no entry and renders as nothing. */
	steps: ReadonlyMap<string, StepValues>
}

/** Reads a dot path from JSON-like data. Own properties and array indexes only, so prototypes stay out of reach. */
export function getPath({ value, path }: { value: unknown; path: string }): unknown {
	let current = value
	for (const key of path.split('.')) {
		if (typeof current !== 'object' || current === null) return undefined
		if (Array.isArray(current) && !/^\d+$/.test(key)) return undefined
		if (!Object.hasOwn(current, key)) return undefined
		current = (current as Record<string, unknown>)[key]
	}
	return current
}

/** Cuts to `limit` UTF-16 units, dropping one more rather than splitting a surrogate pair. */
export function truncateText({ text, limit }: { text: string; limit: number }): string {
	if (limit <= 0) return ''
	if (text.length <= limit) return text
	const splitsPair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(limit - 1, limit + 1))
	return text.slice(0, splitsPair ? limit - 1 : limit)
}

function stringify(value: unknown): string {
	if (typeof value === 'string') return value
	return JSON.stringify(value) ?? ''
}

function resolveRef({ ref, scope }: { ref: WorkflowTemplateRef; scope: TemplateScope }) {
	if (ref.kind === 'invalid') return undefined
	if (ref.kind === 'input') return scope.input
	const step = scope.steps.get(ref.stepId)
	if (!step) return ''
	if (ref.kind === 'text') return step.text
	// A null output means the step has no structured output, unlike a null found inside one.
	if (step.output === null) return ''
	return stringify(
		ref.path === null ? step.output : getPath({ value: step.output, path: ref.path }),
	)
}

/**
 * Fills in `{{input}}` and `{{steps.<id>...}}` in one pass over the author's template, so placeholders inside
 * substituted text (which a model or caller wrote) are never expanded. Braces that aren't a reference stay as is.
 */
export function renderTemplate({
	template,
	scope,
}: {
	template: string
	scope: TemplateScope
}): string {
	const limit = WORKFLOW_LIMITS.promptChars
	let text = ''
	let end = 0
	for (const ref of workflowTemplateRefs(template)) {
		text += template.slice(end, ref.start)
		text += resolveRef({ ref, scope }) ?? template.slice(ref.start, ref.end)
		end = ref.end
		// Repeated references to large results could otherwise build a string far past the limit.
		if (text.length > limit) return truncateText({ text, limit })
	}
	return truncateText({ text: text + template.slice(end), limit })
}
