// Pure detection, formatting, JSON tokenization, and search-highlighting helpers for artifact and file previews.
import { looksLikeUnifiedDiff } from './artifact-diff'

export {
	type DiffLineKind,
	type DiffSummary,
	looksLikeUnifiedDiff,
	type ParsedDiff,
	type ParsedDiffLine,
	parseUnifiedDiff,
} from './artifact-diff'

export type ArtifactKind = 'diff' | 'json' | 'code' | 'markdown' | 'image' | 'text'

export interface HighlightSegment {
	text: string
	match: boolean
}

export type JsonTokenKind =
	'key' | 'string' | 'number' | 'boolean' | 'null' | 'punctuation' | 'plain'

export interface JsonToken {
	kind: JsonTokenKind
	text: string
}

export interface FormattedArtifactJson {
	formatted: string
	valid: boolean
	topLevelType: 'object' | 'array' | 'primitive' | null
	entryCount: number | null
}

export interface FilePreviewCapability {
	previewable: boolean
	mode: 'image' | 'text' | null
	reason?: string
}

export const ARTIFACT_PREVIEW_MAX_TEXT_BYTES = 512 * 1024
export const ARTIFACT_PREVIEW_MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_JSON_PARSE_CHARS = 256_000

const RASTER_IMAGE_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/jpg',
	'image/webp',
	'image/gif',
	'image/avif',
])

const CODE_EXTENSION_LABELS: Record<string, string> = {
	ts: 'TypeScript',
	tsx: 'TSX',
	mts: 'TypeScript',
	cts: 'TypeScript',
	js: 'JavaScript',
	jsx: 'JSX',
	mjs: 'JavaScript',
	cjs: 'JavaScript',
	swift: 'Swift',
	py: 'Python',
	rs: 'Rust',
	go: 'Go',
	sql: 'SQL',
	sh: 'Shell',
	bash: 'Shell',
	zsh: 'Shell',
	yml: 'YAML',
	yaml: 'YAML',
	toml: 'TOML',
	html: 'HTML',
	htm: 'HTML',
	css: 'CSS',
	scss: 'SCSS',
	xml: 'XML',
	c: 'C',
	h: 'C/C++',
	cc: 'C++',
	cpp: 'C++',
	hpp: 'C++',
	java: 'Java',
	kt: 'Kotlin',
	rb: 'Ruby',
	php: 'PHP',
	lua: 'Lua',
	zig: 'Zig',
	csv: 'CSV',
	tsv: 'TSV',
	log: 'Log',
}

const TEXT_MEDIA_TYPES = new Set([
	'application/json',
	'application/ld+json',
	'application/xml',
	'application/x-yaml',
	'application/yaml',
	'application/toml',
	'application/javascript',
	'application/typescript',
	'application/x-sh',
	'application/sql',
])

function fileExtension(filename?: string): string {
	if (!filename) return ''
	const base = filename.split('/').pop() ?? filename
	const dot = base.lastIndexOf('.')
	if (dot <= 0 || dot === base.length - 1) return ''
	return base.slice(dot + 1).toLowerCase()
}

function normalizeMediaType(mediaType?: string): string {
	if (!mediaType) return ''
	return (mediaType.split(';')[0] ?? '').trim().toLowerCase()
}

/** Attempts to pretty-print JSON payloads safely with an upper size guard. */
export function formatArtifactJson(raw: string): FormattedArtifactJson {
	const trimmed = raw.trim()
	if (
		!trimmed ||
		trimmed.length > MAX_JSON_PARSE_CHARS ||
		(!trimmed.startsWith('{') && !trimmed.startsWith('['))
	) {
		return { formatted: raw, valid: false, topLevelType: null, entryCount: null }
	}
	try {
		const parsed: unknown = JSON.parse(trimmed)
		if (Array.isArray(parsed)) {
			return {
				formatted: JSON.stringify(parsed, null, 2),
				valid: true,
				topLevelType: 'array',
				entryCount: parsed.length,
			}
		}
		if (parsed !== null && typeof parsed === 'object') {
			return {
				formatted: JSON.stringify(parsed, null, 2),
				valid: true,
				topLevelType: 'object',
				entryCount: Object.keys(parsed).length,
			}
		}
		return {
			formatted: JSON.stringify(parsed, null, 2),
			valid: true,
			topLevelType: 'primitive',
			entryCount: null,
		}
	} catch {
		return { formatted: raw, valid: false, topLevelType: null, entryCount: null }
	}
}

/** Detects the best rich preview kind for a vaulted tool output or uploaded file. */
export function detectArtifactKind(input: {
	content?: string
	contentType?: string
	filename?: string
	mediaType?: string
}): ArtifactKind {
	const media = normalizeMediaType(input.mediaType)
	const ext = fileExtension(input.filename)
	const content = input.content ?? ''

	if (RASTER_IMAGE_TYPES.has(media)) return 'image'
	if (ext === 'diff' || ext === 'patch' || media === 'text/x-diff' || media === 'text/x-patch') {
		return 'diff'
	}
	if (looksLikeUnifiedDiff(content)) return 'diff'

	if (
		input.contentType === 'json' ||
		media === 'application/json' ||
		media.endsWith('+json') ||
		ext === 'json' ||
		ext === 'jsonc'
	) {
		if (!content || formatArtifactJson(content).valid) return 'json'
	}
	if (content && formatArtifactJson(content).valid) return 'json'

	if (media === 'text/markdown' || ext === 'md' || ext === 'mdx' || ext === 'markdown') {
		return 'markdown'
	}
	if (ext in CODE_EXTENSION_LABELS || content.startsWith('#!/')) return 'code'
	return 'text'
}

/** Returns a short human-readable format/language label for the artifact toolbar. */
export function inferArtifactLanguage(input: {
	kind: ArtifactKind
	filename?: string
	mediaType?: string
	content?: string
}): string | null {
	if (input.kind === 'diff') return 'Unified diff'
	if (input.kind === 'json') return 'JSON'
	if (input.kind === 'markdown') return 'Markdown'
	if (input.kind === 'image') return 'Image'
	const ext = fileExtension(input.filename)
	if (ext && CODE_EXTENSION_LABELS[ext]) return CODE_EXTENSION_LABELS[ext]
	if (input.content?.startsWith('#!/')) {
		const firstLine = input.content.split('\n', 1)[0] ?? ''
		if (firstLine.includes('python')) return 'Python'
		if (firstLine.includes('node') || firstLine.includes('bun')) return 'JavaScript'
		if (firstLine.includes('bash') || firstLine.includes('sh')) return 'Shell'
		return 'Script'
	}
	const media = normalizeMediaType(input.mediaType)
	if (media === 'text/csv') return 'CSV'
	if (media === 'text/html') return 'HTML'
	if (media === 'text/css') return 'CSS'
	return null
}

/** Single-pass lightweight tokenizer for syntax-coloring pretty-printed JSON lines. */
export function tokenizeJsonLine(line: string): JsonToken[] {
	const tokens: JsonToken[] = []
	let i = 0
	const len = line.length

	while (i < len) {
		const ch = line[i] ?? ''

		if (ch === ' ' || ch === '\t') {
			let end = i + 1
			while (end < len && (line[end] === ' ' || line[end] === '\t')) end += 1
			tokens.push({ kind: 'plain', text: line.slice(i, end) })
			i = end
			continue
		}

		if (ch === '"') {
			let end = i + 1
			while (end < len) {
				const cur = line[end]
				if (cur === '\\') {
					end += 2
					continue
				}
				if (cur === '"') {
					end += 1
					break
				}
				end += 1
			}
			let after = end
			while (after < len && line[after] === ' ') after += 1
			const isKey = line[after] === ':'
			tokens.push({ kind: isKey ? 'key' : 'string', text: line.slice(i, end) })
			i = end
			continue
		}

		if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === ':' || ch === ',') {
			tokens.push({ kind: 'punctuation', text: ch })
			i += 1
			continue
		}

		if (ch === '-' || (ch >= '0' && ch <= '9')) {
			let end = i + 1
			while (end < len && /[0-9eE.+-]/.test(line[end] ?? '')) end += 1
			tokens.push({ kind: 'number', text: line.slice(i, end) })
			i = end
			continue
		}

		if (line.startsWith('true', i)) {
			tokens.push({ kind: 'boolean', text: 'true' })
			i += 4
			continue
		}
		if (line.startsWith('false', i)) {
			tokens.push({ kind: 'boolean', text: 'false' })
			i += 5
			continue
		}
		if (line.startsWith('null', i)) {
			tokens.push({ kind: 'null', text: 'null' })
			i += 4
			continue
		}

		tokens.push({ kind: 'plain', text: ch })
		i += 1
	}

	return tokens
}

/** Splits `text` into non-matching and matching segments for case-insensitive query highlighting. */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
	const needle = query.trim().toLowerCase()
	if (!needle || !text) return [{ text, match: false }]

	const haystack = text.toLowerCase()
	const segments: HighlightSegment[] = []
	let cursor = 0
	let found = haystack.indexOf(needle, cursor)

	while (found !== -1) {
		if (found > cursor) {
			segments.push({ text: text.slice(cursor, found), match: false })
		}
		const matchEnd = found + needle.length
		segments.push({ text: text.slice(found, matchEnd), match: true })
		cursor = matchEnd
		found = haystack.indexOf(needle, cursor)
	}

	if (cursor < text.length) {
		segments.push({ text: text.slice(cursor), match: false })
	}
	return segments.length > 0 ? segments : [{ text, match: false }]
}

/** Counts case-insensitive occurrences of `query` in `content`. */
export function countQueryMatches(content: string, query: string): number {
	const needle = query.trim().toLowerCase()
	if (!needle || !content) return 0
	const haystack = content.toLowerCase()
	let count = 0
	let pos = 0
	while (true) {
		const idx = haystack.indexOf(needle, pos)
		if (idx === -1) break
		count += 1
		pos = idx + needle.length
	}
	return count
}

/** Builds a descriptive filename for downloading an inspected vaulted slice or artifact. */
export function inferDownloadFilename(input: {
	filename?: string
	toolName?: string
	id?: string
	kind: ArtifactKind
}): string {
	if (input.filename?.trim()) return input.filename.trim()
	const ext =
		input.kind === 'diff'
			? 'diff'
			: input.kind === 'json'
				? 'json'
				: input.kind === 'markdown'
					? 'md'
					: 'txt'
	const prefix = [input.toolName, input.id]
		.filter((part): part is string => Boolean(part?.trim()))
		.map((part) => part.replace(/[^a-zA-Z0-9._-]+/g, '-'))
		.join('-')
	return `${prefix || 'artifact'}.${ext}`
}

/** Determines whether an uploaded agent file can be previewed inline safely. */
export function getFilePreviewCapability(file: {
	mediaType: string
	filename: string
	size: number
}): FilePreviewCapability {
	const media = normalizeMediaType(file.mediaType)
	const ext = fileExtension(file.filename)

	if (RASTER_IMAGE_TYPES.has(media)) {
		if (file.size > ARTIFACT_PREVIEW_MAX_IMAGE_BYTES) {
			return {
				previewable: false,
				mode: null,
				reason: 'Image exceeds inline preview size limit; download to view.',
			}
		}
		return { previewable: true, mode: 'image' }
	}

	const isTextLike =
		media.startsWith('text/') ||
		media.endsWith('+json') ||
		media.endsWith('+xml') ||
		TEXT_MEDIA_TYPES.has(media) ||
		ext === 'json' ||
		ext === 'jsonc' ||
		ext === 'md' ||
		ext === 'mdx' ||
		ext === 'markdown' ||
		ext === 'diff' ||
		ext === 'patch' ||
		ext === 'txt' ||
		ext in CODE_EXTENSION_LABELS

	if (isTextLike) {
		if (file.size > ARTIFACT_PREVIEW_MAX_TEXT_BYTES) {
			return {
				previewable: false,
				mode: null,
				reason: 'File exceeds inline text preview size limit; download to inspect.',
			}
		}
		return { previewable: true, mode: 'text' }
	}

	return {
		previewable: false,
		mode: null,
		reason: 'Inline preview is not available for this binary file type.',
	}
}

/** Case-insensitive search across uploaded agent file names, media types, and workspace paths. */
export function filterAgentFiles<
	T extends { filename: string; mediaType: string; workspacePath: string },
>(files: readonly T[], query: string): T[] {
	const needle = query.trim().toLowerCase()
	if (!needle) return [...files]
	return files.filter(
		(file) =>
			file.filename.toLowerCase().includes(needle) ||
			file.mediaType.toLowerCase().includes(needle) ||
			file.workspacePath.toLowerCase().includes(needle),
	)
}
