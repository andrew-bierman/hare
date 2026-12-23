// Bounds and checks for the Model tab's Sampling overrides. Limits and messages mirror
// `model.sampling.stopSequences` in packages/definition/src/sampling.ts.
import { ModelSampling } from '@hare/definition'

/** Schema limit: at most this many stop sequences per model. */
export const MAX_STOP_SEQUENCES = 4

/** Schema limit: each stop sequence is 1–64 characters after trimming. */
export const MAX_STOP_SEQUENCE_CHARS = 64

export const STOP_SEQUENCES_FIELD_NAME = 'model.sampling.stopSequences'

export const STOP_SEQUENCES_HINT = `Strings that end the model reply when generated. Up to ${MAX_STOP_SEQUENCES} entries, ${MAX_STOP_SEQUENCE_CHARS} characters each; leave empty for provider default.`

/** Trims whitespace from a stop sequence (and leaves emptiness for validation to reject). */
export function trimStopSequence(sequence: string): string {
	return sequence.trim()
}

/** Trims every stop sequence and drops entries that are empty after trimming. */
export function normalizeStopSequences(sequences: readonly string[]): string[] {
	return sequences.map(trimStopSequence).filter((sequence) => sequence.length > 0)
}

/**
 * Why a single stop sequence cannot be saved, or null when it can. Trims first so a
 * whitespace-only entry is rejected, and returns the same message as AgentDefinitionV1.
 */
export function stopSequenceProblem(sequence: string): string | null {
	const parsed = ModelSampling.safeParse({ stopSequences: [trimStopSequence(sequence)] })
	if (parsed.success) return null
	return parsed.error.issues[0]?.message ?? null
}

/** Field name matching validateAgentDefinition's key for a schema issue path. */
function fieldName(path: ReadonlyArray<PropertyKey>): string {
	return path.reduce<string>((name, segment) => {
		if (typeof segment === 'number') return `${name}[${segment}]`
		const key = String(segment)
		return name ? `${name}.${key}` : key
	}, '')
}

/**
 * Save-time validation for `model.sampling.stopSequences`, keyed by the same field paths
 * validateAgentDefinition emits (`model.sampling.stopSequences` / `model.sampling.stopSequences[i]`).
 * Values are trimmed first so whitespace-only entries are rejected as empty.
 */
export function stopSequencesFieldErrors(sequences: readonly string[]): Record<string, string> {
	const parsed = ModelSampling.safeParse({ stopSequences: sequences.map(trimStopSequence) })
	const fields: Record<string, string> = {}
	if (!parsed.success) {
		for (const issue of parsed.error.issues) {
			const name = fieldName(['model', 'sampling', ...issue.path])
			if (!(name in fields)) fields[name] = issue.message
		}
	}
	return fields
}
