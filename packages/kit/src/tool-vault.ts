/**
 * Full tool-result persistence in Durable Object SQLite (`hare_tool_outputs`) so large tool outputs
 * never blow the model's prompt context while staying fully inspectable on later turns via
 * `read_tool_output` — natively for every agent, with or without Workspace or Code Mode.
 */
import type { Sql } from './sql'
import { capToolResult, redactToolResult } from './tool-result'
import {
	extractToolOutputMeta,
	extractVaultedToolOutputRef,
	type ToolOutputContentType,
	type ToolOutputHandleMeta,
	type ToolOutputSlice,
	type VaultedToolOutputRef,
} from './tool-vault-ref'

export {
	extractToolOutputMeta,
	extractVaultedToolOutputRef,
	type ToolOutputContentType,
	type ToolOutputHandleMeta,
	type ToolOutputSlice,
	type VaultedToolOutputRef,
}

/** Built-in tool name the model calls to inspect spilled tool outputs. */
export const READ_TOOL_OUTPUT_TOOL_NAME = 'read_tool_output'

/** Safety ceiling for one stored body in DO SQLite (well below SQLite's ~2 MB row limit). */
export const MAX_STORED_TOOL_OUTPUT_CHARS = 512_000

/** Most persisted tool outputs kept per thread before pruning oldest entries. */
export const MAX_STORED_TOOL_OUTPUT_ROWS = 200

/** Default character window returned by `read_tool_output`. */
export const DEFAULT_READ_TOOL_OUTPUT_CHARS = 4_000

/** Hard ceiling for a single `read_tool_output` slice. */
export const MAX_READ_TOOL_OUTPUT_CHARS = 16_000

export interface ToolOutputSummary {
	id: string
	toolCallId: string
	toolName: string
	turnId: string | null
	contentType: ToolOutputContentType
	totalChars: number
	totalLines: number
	truncatedAtStore: boolean
	createdAt: number
}

export interface ToolOutputRecord extends ToolOutputSummary {
	body: string
}

export interface SaveToolOutputInput {
	toolCallId: string
	toolName: string
	turnId?: string | null
	contentType: ToolOutputContentType
	body: string
	now?: number
}

export interface ToolOutputVault {
	save(input: SaveToolOutputInput): ToolOutputSummary
	/** Looks up by artifact handle `id` first, then falls back to the newest row matching `toolCallId`. */
	get(ref: string): ToolOutputRecord | null
	list(limit?: number): ToolOutputSummary[]
}

/** Slices `[start, start + maxLen)` without splitting a UTF-16 surrogate pair or copying the full tail. */
function sliceRangeWellFormed(value: string, start: number, maxLen: number): string {
	if (maxLen <= 0 || start >= value.length) return ''
	if (start <= 0 && maxLen >= value.length) return value
	const safeStart = Math.max(0, start)
	const end = Math.min(value.length, safeStart + maxLen)
	if (end >= value.length) return safeStart === 0 ? value : value.slice(safeStart)
	const last = value.charCodeAt(end - 1)
	if (last >= 0xd800 && last <= 0xdbff) {
		const next = value.charCodeAt(end)
		if (next >= 0xdc00 && next <= 0xdfff) return value.slice(safeStart, end - 1)
	}
	return value.slice(safeStart, end)
}

/** Slices `[0, end)` without splitting a UTF-16 surrogate pair. */
function sliceWellFormed(value: string, end: number): string {
	return sliceRangeWellFormed(value, 0, end)
}

/** Advances `start` past a lone trailing low surrogate so character pagination stays valid UTF-16. */
function alignSliceStart(value: string, start: number): number {
	if (start <= 0) return 0
	if (start >= value.length) return value.length
	const code = value.charCodeAt(start)
	if (code >= 0xdc00 && code <= 0xdfff) {
		const prev = value.charCodeAt(start - 1)
		if (prev >= 0xd800 && prev <= 0xdbff) return start + 1
	}
	return start
}

function countLines(text: string): number {
	if (text.length === 0) return 0
	let lines = 1
	let pos = text.indexOf('\n')
	while (pos !== -1) {
		lines += 1
		pos = text.indexOf('\n', pos + 1)
	}
	return lines
}

function makeToolOutputHandle(): string {
	return `to_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
}

/** Safe JSON serialization that handles BigInt, shared references, and true cycles without throwing. */
function safeJsonStringify(value: unknown, space?: number): string | undefined {
	const ancestors: object[] = []
	return JSON.stringify(
		value,
		function (this: unknown, _key: string, current: unknown) {
			if (typeof current === 'bigint') return current.toString()
			if (current === null || typeof current !== 'object') return current
			while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop()
			if (ancestors.includes(current)) return '[Circular]'
			ancestors.push(current)
			return current
		},
		space,
	)
}

/** Safe compact serialization for size checks without pretty-printing unless the result actually spills. */
function serializeToolOutputCompact(value: unknown): {
	contentType: ToolOutputContentType
	compact: string
} {
	if (typeof value === 'string') {
		return { contentType: 'text', compact: value }
	}
	try {
		const compact = safeJsonStringify(value)
		if (compact === undefined) {
			return { contentType: 'text', compact: String(value) }
		}
		return { contentType: 'json', compact }
	} catch {
		return { contentType: 'text', compact: String(value) }
	}
}

/** DO SQLite-backed store for persisted tool outputs (`hare_tool_outputs`). */
export function sqlToolOutputVault(
	sql: Sql,
	options: { maxStoredChars?: number; maxRows?: number } = {},
): ToolOutputVault {
	const maxStoredChars = options.maxStoredChars ?? MAX_STORED_TOOL_OUTPUT_CHARS
	const maxRows = options.maxRows ?? MAX_STORED_TOOL_OUTPUT_ROWS
	let ready = false
	let knownCount: number | null = null
	let uncountedSaves = 0

	const ensureTable = () => {
		if (ready) return
		sql`CREATE TABLE IF NOT EXISTS hare_tool_outputs (
			id TEXT PRIMARY KEY,
			tool_call_id TEXT NOT NULL,
			tool_name TEXT NOT NULL,
			turn_id TEXT,
			content_type TEXT NOT NULL,
			body TEXT NOT NULL,
			total_chars INTEGER NOT NULL,
			total_lines INTEGER NOT NULL,
			truncated_at_store INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL
		)`
		sql`CREATE INDEX IF NOT EXISTS hare_tool_outputs_created_at_idx
			ON hare_tool_outputs (created_at)`
		sql`CREATE INDEX IF NOT EXISTS hare_tool_outputs_tool_call_id_idx
			ON hare_tool_outputs (tool_call_id, created_at DESC)`
		ready = true
	}

	const mapSummary = (row: {
		id: string
		toolCallId: string
		toolName: string
		turnId: string | null
		contentType: string
		totalChars: number
		totalLines: number
		truncatedAtStore: number
		createdAt: number
	}): ToolOutputSummary => ({
		id: row.id,
		toolCallId: row.toolCallId,
		toolName: row.toolName,
		turnId: row.turnId,
		contentType: row.contentType === 'json' ? 'json' : 'text',
		totalChars: row.totalChars,
		totalLines: row.totalLines,
		truncatedAtStore: row.truncatedAtStore === 1,
		createdAt: row.createdAt,
	})

	return {
		save(input) {
			ensureTable()
			const truncatedAtStore = input.body.length > maxStoredChars
			const storedBody = truncatedAtStore ? sliceWellFormed(input.body, maxStoredChars) : input.body
			const id = makeToolOutputHandle()
			const totalChars = storedBody.length
			const totalLines = countLines(storedBody)
			const createdAt = input.now ?? Date.now()
			const turnId = input.turnId ?? null
			const toolCallId = input.toolCallId || id

			sql`INSERT INTO hare_tool_outputs (
				id, tool_call_id, tool_name, turn_id, content_type, body,
				total_chars, total_lines, truncated_at_store, created_at
			) VALUES (
				${id}, ${toolCallId}, ${input.toolName}, ${turnId}, ${input.contentType}, ${storedBody},
				${totalChars}, ${totalLines}, ${truncatedAtStore ? 1 : 0}, ${createdAt}
			)`

			if (maxRows > 0) {
				if (knownCount === null) {
					const [countRow] = sql<{ count: number }>`SELECT COUNT(*) AS count FROM hare_tool_outputs`
					if (typeof countRow?.count === 'number') {
						knownCount = countRow.count
					} else {
						uncountedSaves += 1
					}
				} else {
					knownCount += 1
				}
				const shouldPrune = knownCount !== null ? knownCount > maxRows : uncountedSaves > maxRows
				if (shouldPrune) {
					sql`DELETE FROM hare_tool_outputs WHERE id NOT IN (
						SELECT id FROM hare_tool_outputs ORDER BY created_at DESC, rowid DESC LIMIT ${maxRows}
					)`
					if (knownCount !== null) knownCount = maxRows
					else uncountedSaves = maxRows
				}
			}

			return {
				id,
				toolCallId,
				toolName: input.toolName,
				turnId,
				contentType: input.contentType,
				totalChars,
				totalLines,
				truncatedAtStore,
				createdAt,
			}
		},

		get(ref) {
			ensureTable()
			const trimmed = ref.trim()
			if (!trimmed) return null
			type Row = {
				id: string
				toolCallId: string
				toolName: string
				turnId: string | null
				contentType: string
				body: string
				totalChars: number
				totalLines: number
				truncatedAtStore: number
				createdAt: number
			}
			const selectById = () =>
				sql<Row>`SELECT
					id, tool_call_id AS toolCallId, tool_name AS toolName, turn_id AS turnId,
					content_type AS contentType, body, total_chars AS totalChars, total_lines AS totalLines,
					truncated_at_store AS truncatedAtStore, created_at AS createdAt
					FROM hare_tool_outputs WHERE id = ${trimmed} LIMIT 1`[0]
			const selectByToolCallId = () =>
				sql<Row>`SELECT
					id, tool_call_id AS toolCallId, tool_name AS toolName, turn_id AS turnId,
					content_type AS contentType, body, total_chars AS totalChars, total_lines AS totalLines,
					truncated_at_store AS truncatedAtStore, created_at AS createdAt
					FROM hare_tool_outputs WHERE tool_call_id = ${trimmed}
					ORDER BY created_at DESC, rowid DESC LIMIT 1`[0]
			// Generated artifact handles always start with `to_`; skip the PK probe for AI SDK toolCallIds.
			const found = trimmed.startsWith('to_')
				? (selectById() ?? selectByToolCallId())
				: selectByToolCallId()
			if (!found) return null
			return { ...mapSummary(found), body: found.body }
		},

		list(limit = 20) {
			ensureTable()
			const bounded = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100)
			return sql<{
				id: string
				toolCallId: string
				toolName: string
				turnId: string | null
				contentType: string
				totalChars: number
				totalLines: number
				truncatedAtStore: number
				createdAt: number
			}>`SELECT
				id, tool_call_id AS toolCallId, tool_name AS toolName, turn_id AS turnId,
				content_type AS contentType, total_chars AS totalChars, total_lines AS totalLines,
				truncated_at_store AS truncatedAtStore, created_at AS createdAt
				FROM hare_tool_outputs ORDER BY created_at DESC, rowid DESC LIMIT ${bounded}`.map(mapSummary)
		},
	}
}

/** Builds a bounded string preview that preserves `[truncated N chars]` and names the saved handle. */
function formatSpilledStringPreview(options: {
	value: string
	maxChars: number
	saved: ToolOutputSummary
}): string {
	const { value, maxChars, saved } = options
	const fullSuffix = ` [truncated ${value.length} chars] (full output saved as ${saved.id}; call ${READ_TOOL_OUTPUT_TOOL_NAME})`
	const compactSuffix = ` [truncated ${value.length} chars] (id: ${saved.id})`
	const minimalSuffix = ` [truncated ${value.length} chars]`
	const suffix =
		fullSuffix.length < maxChars
			? fullSuffix
			: compactSuffix.length < maxChars
				? compactSuffix
				: minimalSuffix
	if (maxChars <= suffix.length) return suffix.trimStart().slice(0, maxChars)
	return `${sliceWellFormed(value, maxChars - suffix.length)}${suffix}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
	const proto = Object.getPrototypeOf(value)
	return proto === Object.prototype || proto === null
}

function makeHandleMeta(saved: ToolOutputSummary): ToolOutputHandleMeta {
	return {
		id: saved.id,
		totalChars: saved.totalChars,
		totalLines: saved.totalLines,
		hint: `Full output saved (${saved.totalChars} chars, ${saved.totalLines} lines). Call ${READ_TOOL_OUTPUT_TOOL_NAME} with id "${saved.id}" to inspect more.`,
	}
}

export interface PersistAndCapResult {
	output: unknown
	persisted: ToolOutputSummary | null
}

/**
 * Redacts secrets, checks whether `output` exceeds `maxChars`, persists the full redacted body in
 * `vault` when truncated, and returns a bounded preview + handle for the model's turn prompt.
 */
export function persistAndCapToolResult(options: {
	output: unknown
	maxChars: number
	secrets?: readonly (string | undefined)[]
	toolCallId: string
	toolName: string
	turnId?: string | null
	vault: ToolOutputVault
	now?: number
}): PersistAndCapResult {
	const { maxChars, toolCallId, toolName, turnId, vault, now } = options
	const redacted = redactToolResult(options.output, options.secrets ?? [])
	if (redacted === null || redacted === undefined || typeof redacted === 'boolean') {
		return { output: redacted, persisted: null }
	}
	if (typeof redacted === 'number') return { output: redacted, persisted: null }

	if (typeof redacted === 'string') {
		if (redacted.length <= maxChars) {
			return { output: redacted, persisted: null }
		}
		const saved = vault.save({
			toolCallId,
			toolName,
			turnId,
			contentType: 'text',
			body: redacted,
			now,
		})
		return {
			output: formatSpilledStringPreview({ value: redacted, maxChars, saved }),
			persisted: saved,
		}
	}

	const serialized = serializeToolOutputCompact(redacted)
	let spilled = serialized.compact.length > maxChars
	if (!spilled) {
		const cappedDirect = capToolResult(redacted, maxChars)
		if (cappedDirect !== redacted) {
			spilled = serializeToolOutputCompact(cappedDirect).compact !== serialized.compact
		}
	}

	if (!spilled) {
		return { output: redacted, persisted: null }
	}

	const storedBody =
		serialized.contentType === 'json'
			? (safeJsonStringify(redacted, 2) ?? serialized.compact)
			: serialized.compact

	const saved = vault.save({
		toolCallId,
		toolName,
		turnId,
		contentType: serialized.contentType,
		body: storedBody,
		now,
	})

	const meta = makeHandleMeta(saved)
	const metaSize = JSON.stringify({ _toolOutput: meta }).length + 16
	const previewBudget = Math.max(80, maxChars - metaSize)
	const preview = capToolResult(redacted, previewBudget)

	if (isPlainRecord(preview)) {
		return {
			output: { ...preview, _toolOutput: meta },
			persisted: saved,
		}
	}
	if (Array.isArray(preview)) {
		return {
			output: [...preview, { _toolOutput: meta }],
			persisted: saved,
		}
	}
	return {
		output: {
			preview,
			_toolOutput: meta,
		},
		persisted: saved,
	}
}

/**
 * Ensures custom `toModelOutput` renderers (such as `web_fetch`, `web_search`, `browser`, and
 * `call_tool`) still surface the saved artifact handle when their own text renderer ignores extra
 * fields like `_toolOutput`.
 */
export function attachToolOutputHandleToModelOutput<
	T extends { type: string; value?: unknown },
>(options: { output: unknown; rendered: T }): T {
	const meta = extractToolOutputMeta(options.output)
	if (!meta) return options.rendered
	if (options.rendered.type === 'text' && typeof options.rendered.value === 'string') {
		if (options.rendered.value.includes(meta.id)) return options.rendered
		const note = `\n\n[Full tool output saved as ${meta.id} (${meta.totalChars} chars, ${meta.totalLines} lines). Call ${READ_TOOL_OUTPUT_TOOL_NAME}({ id: "${meta.id}" }) to read more.]`
		return { ...options.rendered, value: `${options.rendered.value}${note}` }
	}
	if (options.rendered.type === 'json' && isPlainRecord(options.rendered.value)) {
		if ('_toolOutput' in options.rendered.value) return options.rendered
		return { ...options.rendered, value: { ...options.rendered.value, _toolOutput: meta } }
	}
	return options.rendered
}

export interface ReadToolOutputSliceOptions {
	record: ToolOutputRecord
	/** 0-based character offset (used when `startLine`/`endLine` and `query` are omitted). */
	offset?: number
	/** Maximum characters to return in this slice (clamped to `[1, maxLimit]`). */
	limit?: number
	/** 1-based inclusive starting line number. */
	startLine?: number
	/** 1-based inclusive ending line number. */
	endLine?: number
	/** Optional case-insensitive substring filter across lines. */
	query?: string
	/** Upper bound enforced by the host (typically the agent's `maxResultChars`). */
	maxLimit?: number
}

/** Reads a bounded character window, line range, or line-level search over a persisted tool output. */
export function readToolOutputSlice(options: ReadToolOutputSliceOptions): ToolOutputSlice {
	const { record } = options
	const hardMax = Math.max(
		1,
		Math.min(options.maxLimit ?? MAX_READ_TOOL_OUTPUT_CHARS, MAX_READ_TOOL_OUTPUT_CHARS),
	)
	const limit = Math.min(
		Math.max(
			Math.trunc(options.limit ?? DEFAULT_READ_TOOL_OUTPUT_CHARS) || DEFAULT_READ_TOOL_OUTPUT_CHARS,
			1,
		),
		hardMax,
	)
	const base = {
		id: record.id,
		toolCallId: record.toolCallId,
		toolName: record.toolName,
		contentType: record.contentType,
		totalChars: record.totalChars,
		totalLines: record.totalLines,
		truncatedAtStore: record.truncatedAtStore,
	}

	const query = options.query?.trim()
	if (query) {
		const needle = query.toLowerCase()
		const body = record.body
		const matched: string[] = []
		let usedChars = 0
		let matchCount = 0
		let hasMore = false
		let nextStartLine: number | undefined
		const fromLine = Math.max(1, Math.trunc(options.startLine ?? 1) || 1)
		if (body.length > 0 && !needle.includes('\n')) {
			let pos = 0
			let lineNum = 1
			while (lineNum < fromLine) {
				const nl = body.indexOf('\n', pos)
				if (nl === -1) {
					pos = body.length + 1
					break
				}
				pos = nl + 1
				lineNum += 1
			}
			if (pos <= body.length) {
				const lowerBody = body.toLowerCase()
				if (lowerBody.length === body.length) {
					for (;;) {
						const hit = lowerBody.indexOf(needle, pos)
						if (hit === -1) break
						let nl = body.indexOf('\n', pos)
						while (nl !== -1 && nl < hit) {
							pos = nl + 1
							lineNum += 1
							nl = body.indexOf('\n', pos)
						}
						const hasNextLine = nl !== -1
						const line = body.slice(pos, hasNextLine ? nl : body.length)
						matchCount += 1
						const formatted = `${lineNum}: ${line}`
						const addition = matched.length === 0 ? formatted.length : formatted.length + 1
						if (usedChars + addition > limit) {
							const cutFirstMatch = matched.length === 0
							if (cutFirstMatch) {
								matched.push(sliceWellFormed(formatted, limit))
							}
							const nextLine = cutFirstMatch ? lineNum + 1 : lineNum
							hasMore = !cutFirstMatch || hasNextLine
							if (hasMore) nextStartLine = nextLine
							break
						}
						matched.push(formatted)
						usedChars += addition
						if (!hasNextLine) break
						pos = nl + 1
						lineNum += 1
					}
				} else {
					for (;;) {
						const nl = body.indexOf('\n', pos)
						const hasNextLine = nl !== -1
						const line = body.slice(pos, hasNextLine ? nl : body.length)
						if (line.toLowerCase().includes(needle)) {
							matchCount += 1
							const formatted = `${lineNum}: ${line}`
							const addition = matched.length === 0 ? formatted.length : formatted.length + 1
							if (usedChars + addition > limit) {
								const cutFirstMatch = matched.length === 0
								if (cutFirstMatch) {
									matched.push(sliceWellFormed(formatted, limit))
								}
								const nextLine = cutFirstMatch ? lineNum + 1 : lineNum
								hasMore = !cutFirstMatch || hasNextLine
								if (hasMore) nextStartLine = nextLine
								break
							}
							matched.push(formatted)
							usedChars += addition
						}
						if (!hasNextLine) break
						pos = nl + 1
						lineNum += 1
					}
				}
			}
		}
		return {
			...base,
			mode: 'search',
			matchCount,
			hasMore,
			...(nextStartLine !== undefined && { nextStartLine }),
			content: matched.join('\n'),
		}
	}

	if (options.startLine !== undefined || options.endLine !== undefined) {
		const body = record.body
		const total =
			body.length === 0 ? 0 : record.totalLines > 0 ? record.totalLines : countLines(body)
		const start = Math.min(
			Math.max(Math.trunc(options.startLine ?? 1) || 1, 1),
			Math.max(1, total + 1),
		)
		const requestedEnd =
			options.endLine !== undefined
				? Math.min(Math.max(Math.trunc(options.endLine) || start, start), total)
				: total
		const picked: string[] = []
		let usedChars = 0
		let actualEnd = start - 1
		let cutByCharLimit = false
		if (start <= requestedEnd) {
			let pos = 0
			let currentLine = 1
			while (currentLine < start) {
				const nl = body.indexOf('\n', pos)
				if (nl === -1) {
					pos = body.length + 1
					break
				}
				pos = nl + 1
				currentLine += 1
			}
			for (let lineNum = start; lineNum <= requestedEnd && pos <= body.length; lineNum++) {
				const nl = body.indexOf('\n', pos)
				const line = body.slice(pos, nl === -1 ? body.length : nl)
				const addition = picked.length === 0 ? line.length : line.length + 1
				if (usedChars + addition > limit) {
					if (picked.length === 0) {
						picked.push(sliceWellFormed(line, limit))
						actualEnd = lineNum
					}
					cutByCharLimit = true
					break
				}
				picked.push(line)
				usedChars += addition
				actualEnd = lineNum
				if (nl === -1) break
				pos = nl + 1
			}
		}
		const hasMore = cutByCharLimit || actualEnd < total
		const nextStartLine = hasMore
			? cutByCharLimit && actualEnd < start
				? start
				: actualEnd + 1
			: undefined
		return {
			...base,
			mode: 'lines',
			startLine: start,
			endLine: Math.max(actualEnd, start - 1),
			hasMore,
			...(nextStartLine !== undefined && nextStartLine <= total && { nextStartLine }),
			content: picked.join('\n'),
		}
	}

	const rawOffset = Math.max(0, Math.trunc(options.offset ?? 0) || 0)
	const startOffset = alignSliceStart(record.body, rawOffset)
	const content = sliceRangeWellFormed(record.body, startOffset, limit)
	const endOffset = startOffset + content.length
	const hasMore = endOffset < record.body.length
	return {
		...base,
		mode: 'chars',
		startOffset,
		endOffset,
		hasMore,
		...(hasMore && { nextOffset: endOffset }),
		content,
	}
}
