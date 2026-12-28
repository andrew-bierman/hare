// Bounds and checks for the sampling and vendor provider options in Advanced model settings. Limits,
// gating, and messages mirror packages/definition/src/sampling.ts.
import { ModelProviderOptions, ModelSampling, modelProviderOf } from '@hare/definition'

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

export const PROVIDER_OPTIONS_FIELD_NAME = 'model.providerOptions'

export const ANTHROPIC_THINKING_BUDGET_MIN = 1024
export const ANTHROPIC_THINKING_BUDGET_MAX = 64_000
export const GOOGLE_THINKING_BUDGET_MIN = 0
export const GOOGLE_THINKING_BUDGET_MAX = 32_768

export const OPENAI_TEXT_VERBOSITY_LEVELS = ['low', 'medium', 'high'] as const
export type OpenaiTextVerbosity = (typeof OPENAI_TEXT_VERBOSITY_LEVELS)[number]

export const PROVIDER_OPTIONS_HINT =
	'Vendor-specific options for the chat model. Leave blank for provider default; only the matching provider family receives them.'

export type ProviderOptionsVendor = 'anthropic' | 'openai' | 'google'

/** The provider vendor whose options apply to this model id, or null when none do. */
export function providerOptionsVendor(modelId: string): ProviderOptionsVendor | null {
	const provider = modelProviderOf(modelId)
	return provider === 'anthropic' || provider === 'openai' || provider === 'google'
		? provider
		: null
}

/**
 * Schema validation for `model.providerOptions`, keyed by the same paths
 * validateAgentDefinition emits (`model.providerOptions.<vendor>.<field>`).
 */
export function providerOptionsFieldErrors(providerOptions: unknown): Record<string, string> {
	const parsed = ModelProviderOptions.safeParse(providerOptions)
	const fields: Record<string, string> = {}
	if (!parsed.success) {
		for (const issue of parsed.error.issues) {
			const name = fieldName(['model', 'providerOptions', ...issue.path])
			if (!(name in fields)) fields[name] = issue.message
		}
	}
	return fields
}

/** Applies one entry's blur: trims it, or rejects (removes) it when blank after trimming. */
export function blurStopSequenceEntry(
	entries: readonly string[],
	index: number,
	raw: string,
): string[] {
	const normalized = normalizeStopSequences([raw])
	const next = [...entries]
	if (normalized.length === 0) next.splice(index, 1)
	else next[index] = normalized[0]
	return next
}
