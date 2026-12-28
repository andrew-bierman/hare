import {
	ELICITATION_FRAME,
	type ElicitationField,
	type ElicitationPrompt,
	type ElicitationValue,
} from '@hare/definition'

/** What a form's controls hold, by field key: inputs give strings, checkboxes the rest. */
export type Draft = Record<string, string | boolean | string[]>

/** A time as the `datetime-local` input holds it, so a default is shown before it is sent. */
function localDateTime(value: string) {
	const time = new Date(value)
	return new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function initialDraft(fields: ElicitationField[]): Draft {
	return Object.fromEntries(
		fields.flatMap((field) => {
			if (field.default === undefined) return []
			if (typeof field.default === 'number') return [[field.key, String(field.default)]]
			if (field.type === 'text' && field.format === 'date-time') {
				return [[field.key, localDateTime(field.default as string)]]
			}
			return [[field.key, field.default]]
		}),
	)
}

/** The answer to send: untouched or emptied inputs are left out, numbers and times converted. */
export function draftContent(fields: ElicitationField[], draft: Draft) {
	const content: Record<string, ElicitationValue> = {}
	for (const field of fields) {
		const value = draft[field.key]
		if (field.type === 'boolean') {
			if (value !== undefined || field.required) content[field.key] = value === true
		} else if (field.type === 'multiselect') {
			const chosen = Array.isArray(value) ? value : []
			if (chosen.length > 0 || field.required) content[field.key] = chosen
		} else if (typeof value === 'string' && value !== '') {
			if (field.type === 'number' || field.type === 'integer') content[field.key] = Number(value)
			else if (field.type === 'text' && field.format === 'date-time') {
				// The picker gives local time without a zone.
				const time = new Date(value)
				content[field.key] = Number.isNaN(time.getTime()) ? value : time.toISOString()
			} else content[field.key] = value
		}
	}
	return content
}

/** The waiting list a socket message carries, or null when it is some other frame. */
export function elicitationsFromFrame(data: unknown): ElicitationPrompt[] | null {
	if (typeof data !== 'string' || !data.includes(ELICITATION_FRAME)) return null
	try {
		const frame = JSON.parse(data) as { type?: unknown; pending?: unknown }
		return frame.type === ELICITATION_FRAME && Array.isArray(frame.pending)
			? (frame.pending as ElicitationPrompt[])
			: null
	} catch {
		return null
	}
}
