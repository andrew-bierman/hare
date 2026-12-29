export const DEFAULT_MEMORY_MAX_TOKENS = 4_000

const CHARS_PER_TOKEN = 4
const NEAR_BUDGET_RATIO = 0.8

export type MemoryBudgetStatus = 'ok' | 'near' | 'over'

export interface MemoryBudgetSummary {
	estimatedTokens: number
	maxTokens: number
	ratio: number
	percent: number
	status: MemoryBudgetStatus
	overByTokens: number
}

/** Approximates token count (~4 UTF-16 chars/token) for client-side memory budget feedback. */
export function estimateMemoryTokens(text: string): number {
	if (text.length === 0) return 0
	return Math.ceil(text.length / CHARS_PER_TOKEN)
}

/** Summarizes how much of an agent's configured memory token budget a draft uses. */
export function memoryBudgetState(
	text: string,
	maxTokens = DEFAULT_MEMORY_MAX_TOKENS,
): MemoryBudgetSummary {
	const budget = Math.max(1, Math.floor(maxTokens))
	const estimatedTokens = estimateMemoryTokens(text)
	const ratio = estimatedTokens / budget
	const percent = Math.round(ratio * 100)
	const overByTokens = Math.max(0, estimatedTokens - budget)
	const status: MemoryBudgetStatus =
		estimatedTokens > budget ? 'over' : ratio >= NEAR_BUDGET_RATIO ? 'near' : 'ok'
	return {
		estimatedTokens,
		maxTokens: budget,
		ratio,
		percent,
		status,
		overByTokens,
	}
}
