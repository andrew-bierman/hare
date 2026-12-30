// Pure helpers for rich artifact inspection (CSV/TSV tables, severity logs, multi-file diff jumps,
// match navigation) and uploaded agent-file categorization and sorting.
import type { ParsedDiffLine } from '@/lib/artifact-preview'

export interface ParsedTableArtifact {
	delimiter: ',' | '\t'
	headers: string[]
	rows: string[][]
	totalRows: number
	truncated: boolean
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'other'
export type LogLevelFilter = 'all' | 'error' | 'warn'

export interface AnalyzedLogLine {
	lineNumber: number
	level: LogLevel
	text: string
}

export interface LogSummary {
	errors: number
	warnings: number
	infos: number
	debugs: number
	classified: number
}

export interface AnalyzedLogArtifact {
	lines: AnalyzedLogLine[]
	summary: LogSummary
}

export interface DiffFileJump {
	path: string
	shortName: string
	lineIndex: number
	additions: number
	deletions: number
}

export type AgentFileCategory = 'all' | 'image' | 'code' | 'document'
export type AgentFileSort = 'newest' | 'largest' | 'name'

const MAX_TABLE_PARSE_CHARS = 200_000
const MAX_TABLE_PREVIEW_ROWS = 250
const MAX_TABLE_COLUMNS = 50
const MAX_LOG_ANALYZE_CHARS = 256_000

const CODE_EXTENSIONS_LIST = [
	'ts',
	'tsx',
	'mts',
	'cts',
	'js',
	'jsx',
	'mjs',
	'cjs',
	'swift',
	'py',
	'rs',
	'go',
	'sql',
	'sh',
	'bash',
	'zsh',
	'yml',
	'yaml',
	'toml',
	'html',
	'htm',
	'css',
	'scss',
	'xml',
	'c',
	'h',
	'cc',
	'cpp',
	'hpp',
	'java',
	'kt',
	'rb',
	'php',
	'lua',
	'zig',
] as const

const NON_TABULAR_EXTENSIONS = new Set<string>([
	...CODE_EXTENSIONS_LIST,
	'md',
	'mdx',
	'markdown',
	'json',
	'jsonc',
	'diff',
	'patch',
	'log',
])

const NON_LOG_EXTENSIONS = new Set<string>([
	...CODE_EXTENSIONS_LIST,
	'md',
	'mdx',
	'markdown',
	'csv',
	'tsv',
	'json',
	'jsonc',
	'diff',
	'patch',
])

const CODE_FILE_EXTENSIONS = new Set<string>([
	...CODE_EXTENSIONS_LIST,
	'json',
	'jsonc',
	'csv',
	'tsv',
	'diff',
	'patch',
	'log',
])

function extractExtension(filename?: string): string {
	if (!filename) return ''
	const base = filename.split('/').pop() ?? filename
	const dot = base.lastIndexOf('.')
	if (dot <= 0 || dot === base.length - 1) return ''
	return base.slice(dot + 1).toLowerCase()
}

function normalizeMime(mediaType?: string): string {
	if (!mediaType) return ''
	return (mediaType.split(';')[0] ?? '').trim().toLowerCase()
}

/** Parses RFC-4180 delimited records (CSV or TSV), stopping gracefully at `maxRecords`. */
function parseDelimitedRecords(
	content: string,
	delimiter: ',' | '\t',
	maxRecords: number,
): { records: string[][]; truncated: boolean; totalCounted: number } {
	const records: string[][] = []
	let row: string[] = []
	let field = ''
	let inQuotes = false
	let truncated = false
	let totalCounted = 0

	const pushRow = () => {
		if (row.length === 0 && field === '') return
		row.push(field)
		field = ''
		const nonEmpty = row.some((cell) => cell.trim() !== '')
		if (nonEmpty) {
			totalCounted += 1
			if (records.length < maxRecords) {
				records.push(row)
			} else {
				truncated = true
			}
		}
		row = []
	}

	const len = content.length
	for (let i = 0; i < len; i += 1) {
		const ch = content[i] ?? ''
		if (inQuotes) {
			if (ch === '"') {
				if (content[i + 1] === '"') {
					field += '"'
					i += 1
				} else {
					inQuotes = false
				}
			} else {
				field += ch
			}
			continue
		}
		if (ch === '"' && field === '') {
			inQuotes = true
			continue
		}
		if (ch === delimiter) {
			row.push(field)
			field = ''
			continue
		}
		if (ch === '\r') {
			if (content[i + 1] === '\n') i += 1
			pushRow()
			continue
		}
		if (ch === '\n') {
			pushRow()
			continue
		}
		field += ch
	}
	pushRow()
	return { records, truncated, totalCounted }
}

/** Detects and parses CSV or TSV artifacts into structured headers and bounded preview rows. */
export function parseTabularArtifact(input: {
	content: string
	filename?: string
	mediaType?: string
}): ParsedTableArtifact | null {
	const { content } = input
	if (!content || content.length > MAX_TABLE_PARSE_CHARS) return null

	const ext = extractExtension(input.filename)
	const mime = normalizeMime(input.mediaType)
	const explicitTsv = ext === 'tsv' || mime === 'text/tab-separated-values'
	const explicitCsv = ext === 'csv' || mime === 'text/csv'

	if (!explicitCsv && !explicitTsv && ext && NON_TABULAR_EXTENSIONS.has(ext)) {
		return null
	}

	const candidateDelimiters: Array<',' | '\t'> = explicitTsv
		? ['\t']
		: explicitCsv
			? [',']
			: ['\t', ',']

	for (const delimiter of candidateDelimiters) {
		if (!content.includes(delimiter)) continue
		const parsed = parseDelimitedRecords(content, delimiter, MAX_TABLE_PREVIEW_ROWS + 1)
		if (parsed.records.length < 2) continue

		const headerRow = parsed.records[0] ?? []
		const colCount = headerRow.length
		if (colCount < 2 || colCount > MAX_TABLE_COLUMNS) continue

		// Heuristic guard when file extension / MIME wasn't explicitly CSV/TSV.
		if (!explicitCsv && !explicitTsv) {
			const headerLooksValid = headerRow.every(
				(cell) => cell.trim().length > 0 && cell.length <= 80 && !/^(?:#|\/\/|\/\*)/.test(cell),
			)
			if (!headerLooksValid) continue
			const sampleCount = Math.min(parsed.records.length, 12)
			let matchingWidths = 0
			for (let r = 1; r < sampleCount; r += 1) {
				if ((parsed.records[r]?.length ?? 0) === colCount) matchingWidths += 1
			}
			if (matchingWidths < sampleCount - 1) continue
		}

		const dataRows = parsed.records.slice(1).map((cells) => {
			if (cells.length === colCount) return cells
			if (cells.length > colCount) return cells.slice(0, colCount)
			return [...cells, ...Array<string>(colCount - cells.length).fill('')]
		})
		return {
			delimiter,
			headers: headerRow.map((cell, index) => cell.trim() || `Column ${index + 1}`),
			rows: dataRows,
			totalRows: Math.max(dataRows.length, parsed.totalCounted - 1),
			truncated: parsed.truncated,
		}
	}

	return null
}

const LOG_ERROR_UPPER_RE =
	/(?:^|[\s[\](:,|])(?:FATAL|ERROR|CRIT|CRITICAL|FAIL|FAILED|ERR!|PANIC|EXCEPTION)(?:$|[\s[\]):,|])/
const LOG_ERROR_STRUCT_RE =
	/(?:^|\s)(?:error|fatal|panic):|\[(?:error|fatal|fail)\]|"(?:level|severity)"\s*:\s*"(?:fatal|error|err|critical)"/i
const LOG_WARN_UPPER_RE = /(?:^|[\s[\](:,|])(?:WARN|WARNING)(?:$|[\s[\]):,|])/
const LOG_WARN_STRUCT_RE =
	/(?:^|\s)(?:warn|warning):|\[(?:warn|warning)\]|"(?:level|severity)"\s*:\s*"(?:warn|warning)"/i
const LOG_INFO_UPPER_RE = /(?:^|[\s[\](:,|])(?:INFO|NOTICE|PASS|OK)(?:$|[\s[\]):,|])/
const LOG_INFO_STRUCT_RE = /(?:^|\s)info:|\[info\]|"(?:level|severity)"\s*:\s*"(?:info|notice)"/i
const LOG_DEBUG_UPPER_RE = /(?:^|[\s[\](:,|])(?:DEBUG|TRACE|VERBOSE)(?:$|[\s[\]):,|])/
const LOG_DEBUG_STRUCT_RE =
	/(?:^|\s)(?:debug|trace):|\[(?:debug|trace)\]|"(?:level|severity)"\s*:\s*"(?:debug|trace)"/i

/** Classifies a single log or structured-output line by severity level. */
export function classifyLogLine(line: string): LogLevel {
	if (!line) return 'other'
	if (LOG_ERROR_UPPER_RE.test(line) || LOG_ERROR_STRUCT_RE.test(line)) return 'error'
	if (LOG_WARN_UPPER_RE.test(line) || LOG_WARN_STRUCT_RE.test(line)) return 'warn'
	if (LOG_INFO_UPPER_RE.test(line) || LOG_INFO_STRUCT_RE.test(line)) return 'info'
	if (LOG_DEBUG_UPPER_RE.test(line) || LOG_DEBUG_STRUCT_RE.test(line)) return 'debug'
	return 'other'
}

/** Detects multi-line log streams and computes severity counts in a single pass. */
export function analyzeLogArtifact(input: {
	content: string
	filename?: string
	mediaType?: string
	startLine?: number
}): AnalyzedLogArtifact | null {
	const { content } = input
	if (!content || content.length > MAX_LOG_ANALYZE_CHARS) return null

	const ext = extractExtension(input.filename)
	const explicitLog = ext === 'log'
	if (!explicitLog && ext && NON_LOG_EXTENSIONS.has(ext)) return null

	const rawLines = content.split('\n')
	if (!explicitLog && rawLines.length < 2) return null

	const startLine = input.startLine ?? 1
	const lines: AnalyzedLogLine[] = new Array<AnalyzedLogLine>(rawLines.length)
	let errors = 0
	let warnings = 0
	let infos = 0
	let debugs = 0

	for (let i = 0; i < rawLines.length; i += 1) {
		const text = rawLines[i] ?? ''
		const level = classifyLogLine(text)
		if (level === 'error') errors += 1
		else if (level === 'warn') warnings += 1
		else if (level === 'info') infos += 1
		else if (level === 'debug') debugs += 1
		lines[i] = { lineNumber: startLine + i, level, text }
	}

	const classified = errors + warnings + infos + debugs
	if (explicitLog ? classified < 1 : classified < 2) return null
	if (!explicitLog && errors + warnings === 0 && classified < 3) return null

	return {
		lines,
		summary: { errors, warnings, infos, debugs, classified },
	}
}

/** Filters analyzed log lines by severity pill selection. */
export function filterLogLines(
	lines: readonly AnalyzedLogLine[],
	filter: LogLevelFilter,
): AnalyzedLogLine[] {
	if (filter === 'all') return [...lines]
	return lines.filter((line) => line.level === filter)
}

function shortenDiffPath(rawPath: string): string {
	const trimmed = rawPath.replace(/^[ab]\//, '').trim()
	const parts = trimmed.split('/').filter(Boolean)
	if (parts.length <= 2) return trimmed || rawPath
	return parts.slice(-2).join('/')
}

/** Extracts file headers and per-file +/- totals from parsed unified diff lines for quick jumps. */
export function extractDiffFiles(lines: readonly ParsedDiffLine[]): DiffFileJump[] {
	const files: DiffFileJump[] = []
	let current: DiffFileJump | null = null

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]
		if (!line) continue
		if (line.kind === 'file-header') {
			if (line.raw.startsWith('diff --git ')) {
				const parts = line.raw.slice('diff --git '.length).trim().split(/\s+/)
				const rawPath = (parts[1] ?? parts[0] ?? 'file').replace(/^b\//, '')
				current = {
					path: rawPath,
					shortName: shortenDiffPath(rawPath),
					lineIndex: i,
					additions: 0,
					deletions: 0,
				}
				files.push(current)
				continue
			}
			if (line.raw.startsWith('+++ ')) {
				const rawPath = line.raw.slice(4).trim().replace(/^b\//, '')
				if (!current) {
					current = {
						path: rawPath,
						shortName: shortenDiffPath(rawPath),
						lineIndex: i,
						additions: 0,
						deletions: 0,
					}
					files.push(current)
				} else if (rawPath && rawPath !== '/dev/null') {
					current.path = rawPath
					current.shortName = shortenDiffPath(rawPath)
				}
			}
			continue
		}
		if (!current) continue
		if (line.kind === 'add') current.additions += 1
		else if (line.kind === 'remove') current.deletions += 1
	}

	return files
}

/** Collects 0-based indices of lines containing `query` (case-insensitive). */
export function collectMatchingLineIndices(lines: readonly string[], query: string): number[] {
	const needle = query.trim().toLowerCase()
	if (!needle) return []
	const indices: number[] = []
	for (let i = 0; i < lines.length; i += 1) {
		if ((lines[i] ?? '').toLowerCase().includes(needle)) {
			indices.push(i)
		}
	}
	return indices
}

/** Advances the active match cursor circularly across `total` matches. */
export function stepMatchIndex(current: number, total: number, direction: 'next' | 'prev'): number {
	if (total <= 0) return 0
	const normalized = ((current % total) + total) % total
	return direction === 'next' ? (normalized + 1) % total : (normalized - 1 + total) % total
}

/** Classifies an uploaded agent file into a coarse triage category. */
export function classifyAgentFileCategory(file: {
	filename: string
	mediaType: string
}): Exclude<AgentFileCategory, 'all'> {
	const mime = normalizeMime(file.mediaType)
	if (mime.startsWith('image/')) return 'image'
	const ext = extractExtension(file.filename)
	if (
		CODE_FILE_EXTENSIONS.has(ext) ||
		mime === 'application/json' ||
		mime.endsWith('+json') ||
		mime.endsWith('+xml') ||
		mime === 'text/csv' ||
		mime === 'text/tab-separated-values' ||
		mime === 'application/sql' ||
		mime === 'application/javascript' ||
		mime === 'application/typescript' ||
		mime === 'application/x-yaml' ||
		mime === 'application/yaml' ||
		mime === 'application/toml'
	) {
		return 'code'
	}
	return 'document'
}

/** Single-pass category count summary for uploaded agent file filter pills. */
export function summarizeAgentFileCategories(
	files: readonly { filename: string; mediaType: string }[],
): Record<AgentFileCategory, number> {
	const counts: Record<AgentFileCategory, number> = {
		all: files.length,
		image: 0,
		code: 0,
		document: 0,
	}
	for (const file of files) {
		counts[classifyAgentFileCategory(file)] += 1
	}
	return counts
}

/** Filters uploaded agent files by search query + category and sorts without mutating input. */
export function filterAndSortAgentFiles<
	T extends {
		filename: string
		mediaType: string
		workspacePath: string
		size: number
		createdAt: string
	},
>(
	files: readonly T[],
	options: { query: string; category: AgentFileCategory; sort: AgentFileSort },
): T[] {
	const needle = options.query.trim().toLowerCase()
	const filtered = files.filter((file) => {
		if (options.category !== 'all' && classifyAgentFileCategory(file) !== options.category) {
			return false
		}
		if (!needle) return true
		return (
			file.filename.toLowerCase().includes(needle) ||
			file.mediaType.toLowerCase().includes(needle) ||
			file.workspacePath.toLowerCase().includes(needle)
		)
	})
	if (options.sort === 'largest') {
		return [...filtered].sort((a, b) => b.size - a.size || a.filename.localeCompare(b.filename))
	}
	if (options.sort === 'name') {
		return [...filtered].sort((a, b) => a.filename.localeCompare(b.filename))
	}
	return [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
