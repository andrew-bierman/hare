// Pure per-agent composer prompt history persistence and cursor-aware ↑/↓ state machine.

export const PROMPT_HISTORY_STORAGE_PREFIX = 'hare:prompt-history:v1:'
export const MAX_PROMPT_HISTORY_ENTRIES = 50
export const MAX_PROMPT_HISTORY_CHARS = 4_000

export interface PromptHistoryCursor {
	/** Active index into `entries` (0 = oldest, entries.length - 1 = most recent), or null when editing draft. */
	readonly index: number | null
	/** Unsent draft captured when entering history browsing with ArrowUp. */
	readonly savedDraft: string
}

export const INITIAL_PROMPT_HISTORY_CURSOR: PromptHistoryCursor = {
	index: null,
	savedDraft: '',
}

function storageKey(agentId: string): string {
	return `${PROMPT_HISTORY_STORAGE_PREFIX}${agentId}`
}

/** Reads sent prompt history for `agentId` (oldest first, newest last). */
export function readPromptHistory(
	agentId: string,
	storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
		? window.localStorage
		: null,
): string[] {
	if (!agentId || !storage) return []
	try {
		const raw = storage.getItem(storageKey(agentId))
		if (!raw) return []
		const parsed: unknown = JSON.parse(raw)
		if (!Array.isArray(parsed)) return []
		return parsed
			.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
			.slice(-MAX_PROMPT_HISTORY_ENTRIES)
	} catch {
		return []
	}
}

/** Appends a sent prompt to `agentId`'s history, deduplicating consecutive repeats and capping size. */
export function recordPromptHistory(
	agentId: string,
	prompt: string,
	storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = typeof window !== 'undefined'
		? window.localStorage
		: null,
): string[] {
	const trimmed = prompt.trim()
	const existing = readPromptHistory(agentId, storage)
	if (!agentId || !trimmed || trimmed.length > MAX_PROMPT_HISTORY_CHARS) {
		return existing
	}
	const next =
		existing.at(-1) === trimmed
			? existing
			: [...existing, trimmed].slice(-MAX_PROMPT_HISTORY_ENTRIES)
	if (storage) {
		try {
			storage.setItem(storageKey(agentId), JSON.stringify(next))
		} catch {
			// Ignore quota or private-mode errors.
		}
	}
	return next
}

/** True when the textarea caret is collapsed on the first line (so ArrowUp can recall history). */
export function isCaretOnFirstLine(
	value: string,
	selectionStart: number | null,
	selectionEnd: number | null,
): boolean {
	if (selectionStart === null || selectionEnd === null || selectionStart !== selectionEnd) {
		return false
	}
	const beforeCaret = value.slice(0, selectionStart)
	return !beforeCaret.includes('\n')
}

/** True when the textarea caret is collapsed on the last line (so ArrowDown can advance history). */
export function isCaretOnLastLine(
	value: string,
	selectionStart: number | null,
	selectionEnd: number | null,
): boolean {
	if (selectionStart === null || selectionEnd === null || selectionStart !== selectionEnd) {
		return false
	}
	const afterCaret = value.slice(selectionEnd)
	return !afterCaret.includes('\n')
}

export interface PromptHistoryStepResult {
	readonly cursor: PromptHistoryCursor
	readonly nextValue: string
}

/** Advances or rewinds prompt history while preserving the user's unsent draft. */
export function stepPromptHistory(
	entries: readonly string[],
	cursor: PromptHistoryCursor,
	currentValue: string,
	direction: 'older' | 'newer',
): PromptHistoryStepResult | null {
	if (entries.length === 0) return null

	if (direction === 'older') {
		if (cursor.index === null) {
			const nextIndex = entries.length - 1
			const nextValue = entries[nextIndex]
			if (nextValue === undefined) return null
			return {
				cursor: { index: nextIndex, savedDraft: currentValue },
				nextValue,
			}
		}
		if (cursor.index <= 0) return null
		const nextIndex = cursor.index - 1
		const nextValue = entries[nextIndex]
		if (nextValue === undefined) return null
		return {
			cursor: { index: nextIndex, savedDraft: cursor.savedDraft },
			nextValue,
		}
	}

	// direction === 'newer'
	if (cursor.index === null) return null
	if (cursor.index < entries.length - 1) {
		const nextIndex = cursor.index + 1
		const nextValue = entries[nextIndex]
		if (nextValue === undefined) return null
		return {
			cursor: { index: nextIndex, savedDraft: cursor.savedDraft },
			nextValue,
		}
	}

	return {
		cursor: INITIAL_PROMPT_HISTORY_CURSOR,
		nextValue: cursor.savedDraft,
	}
}
