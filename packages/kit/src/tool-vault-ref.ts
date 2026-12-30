export type ToolOutputContentType = 'text' | 'json'

/** Handle metadata attached to truncated structured tool outputs so the model can fetch the rest. */
export interface ToolOutputHandleMeta {
	id: string
	totalChars: number
	totalLines: number
	hint: string
}

export interface ToolOutputSlice {
	id: string
	toolCallId: string
	toolName: string
	contentType: ToolOutputContentType
	totalChars: number
	totalLines: number
	truncatedAtStore: boolean
	mode: 'chars' | 'lines' | 'search'
	startOffset?: number
	endOffset?: number
	startLine?: number
	endLine?: number
	matchCount?: number
	hasMore: boolean
	nextOffset?: number
	/** 1-based line the next page starts at; a search page whose first match was cut resumes after that line. */
	nextStartLine?: number
	content: string
}

export interface VaultedToolOutputRef {
	id: string
	totalChars?: number
	totalLines?: number
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
	const proto = Object.getPrototypeOf(value)
	return proto === Object.prototype || proto === null
}

/** Reads `_toolOutput` handle metadata from a capped tool output, when present. */
export function extractToolOutputMeta(output: unknown): ToolOutputHandleMeta | null {
	const candidate = isPlainRecord(output)
		? output._toolOutput
		: Array.isArray(output) && isPlainRecord(output.at(-1))
			? (output.at(-1) as Record<string, unknown>)._toolOutput
			: undefined
	if (!isPlainRecord(candidate)) return null
	if (
		typeof candidate.id !== 'string' ||
		typeof candidate.totalChars !== 'number' ||
		typeof candidate.totalLines !== 'number' ||
		typeof candidate.hint !== 'string'
	) {
		return null
	}
	return {
		id: candidate.id,
		totalChars: candidate.totalChars,
		totalLines: candidate.totalLines,
		hint: candidate.hint,
	}
}

const SPILLED_STRING_HANDLE_RE =
	/\[truncated (\d+) chars\] \((?:full output saved as |id: )(to_[a-zA-Z0-9_-]+)(?:; call read_tool_output)?\)$/
/** Maximum length of the spilled tool-output suffix; slicing avoids scanning multi-KB payloads. */
const MAX_SPILLED_SUFFIX_CHARS = 160

/** Extracts a vaulted tool output handle from either structured `_toolOutput` metadata or a truncated string preview. */
export function extractVaultedToolOutputRef(output: unknown): VaultedToolOutputRef | null {
	if (typeof output === 'string') {
		if (!output.endsWith(')')) return null
		const tail =
			output.length > MAX_SPILLED_SUFFIX_CHARS ? output.slice(-MAX_SPILLED_SUFFIX_CHARS) : output
		const match = SPILLED_STRING_HANDLE_RE.exec(tail)
		if (match?.[2]) {
			const totalChars = Number(match[1])
			return {
				id: match[2],
				...(Number.isFinite(totalChars) ? { totalChars } : {}),
			}
		}
		return null
	}
	const meta = extractToolOutputMeta(output)
	if (meta) {
		return {
			id: meta.id,
			totalChars: meta.totalChars,
			totalLines: meta.totalLines,
		}
	}
	return null
}
