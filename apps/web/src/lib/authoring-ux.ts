// Pure helpers and preset catalogs for model sampling and provider thinking budgets.

export interface ThinkingBudgetPreset {
	readonly value: number | null
	readonly label: string
}

export const ANTHROPIC_THINKING_PRESETS: readonly ThinkingBudgetPreset[] = [
	{ value: null, label: 'Default' },
	{ value: 2_048, label: '2K' },
	{ value: 8_192, label: '8K' },
	{ value: 16_384, label: '16K' },
	{ value: 32_768, label: '32K' },
] as const

export const GOOGLE_THINKING_PRESETS: readonly ThinkingBudgetPreset[] = [
	{ value: null, label: 'Default' },
	{ value: 0, label: 'Off (0)' },
	{ value: 2_048, label: '2K' },
	{ value: 8_192, label: '8K' },
	{ value: 16_384, label: '16K' },
] as const

export interface SamplingPreset {
	readonly id: 'deterministic' | 'balanced' | 'creative'
	readonly label: string
	readonly description: string
	readonly temperature: number
	readonly topP: number | null
}

export const SAMPLING_PRESETS: readonly SamplingPreset[] = [
	{
		id: 'deterministic',
		label: 'Deterministic',
		description: 'Temperature 0 for repeatable tool calls and structured output',
		temperature: 0,
		topP: null,
	},
	{
		id: 'balanced',
		label: 'Balanced',
		description: 'Temperature 0.7 and Top P 0.9 for everyday conversation',
		temperature: 0.7,
		topP: 0.9,
	},
	{
		id: 'creative',
		label: 'Creative',
		description: 'Temperature 1.1 and Top P 0.95 for brainstorming and prose',
		temperature: 1.1,
		topP: 0.95,
	},
] as const

export interface SamplingNumbers {
	readonly temperature: number | null
	readonly topP: number | null
	readonly maxOutputTokens: number | null
	readonly presencePenalty: number | null
	readonly frequencyPenalty: number | null
	readonly seed: number | null
}

/** Counts how many numeric sampling knobs are customized away from provider defaults. */
export function countCustomizedSamplingFields(sampling: SamplingNumbers): number {
	let count = 0
	if (sampling.temperature !== null) count++
	if (sampling.topP !== null) count++
	if (sampling.maxOutputTokens !== null) count++
	if (sampling.presencePenalty !== null) count++
	if (sampling.frequencyPenalty !== null) count++
	if (sampling.seed !== null) count++
	return count
}

/** Returns the active sampling preset id when temperature and topP match a preset cleanly. */
export function matchingSamplingPreset(sampling: SamplingNumbers): SamplingPreset['id'] | null {
	for (const preset of SAMPLING_PRESETS) {
		if (sampling.temperature === preset.temperature && sampling.topP === preset.topP) {
			return preset.id
		}
	}
	return null
}
