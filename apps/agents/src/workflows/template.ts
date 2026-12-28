import { WORKFLOW_LIMITS } from '@hare/definition'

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

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g
const STEP_REFERENCE = /^steps\.([a-z][a-z0-9_]*)\.(?:(text)|output(?:\.(.+))?)$/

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
	if (text.length <= limit) return text
	const splitsPair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(limit - 1, limit + 1))
	return text.slice(0, splitsPair ? limit - 1 : limit)
}

function stringify(value: unknown): string {
	if (typeof value === 'string') return value
	return JSON.stringify(value) ?? ''
}

function resolve({ reference, scope }: { reference: string; scope: TemplateScope }) {
	if (reference === 'input') return scope.input
	const match = STEP_REFERENCE.exec(reference)
	if (!match) return undefined
	const [, id = '', text, path] = match
	const step = scope.steps.get(id)
	if (!step) return ''
	if (text) return step.text
	// A null output means the step has no structured output, unlike a null found inside one.
	if (step.output === null) return ''
	return stringify(path === undefined ? step.output : getPath({ value: step.output, path }))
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
	for (const match of template.matchAll(PLACEHOLDER)) {
		text += template.slice(end, match.index)
		text += resolve({ reference: match[1]?.trim() ?? '', scope }) ?? match[0]
		end = match.index + match[0].length
		// Repeated references to large results could otherwise build a string far past the limit.
		if (text.length > limit) return truncateText({ text, limit })
	}
	return truncateText({ text: text + template.slice(end), limit })
}
