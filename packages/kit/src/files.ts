// Shared attachment validation, MIME resolution, safe Content-Disposition, and URL helpers.
// Browser-safe (re-exported from `@hare/kit/browser`) so core, agents, and web agree on every limit.

/** Maximum size of a single uploaded chat attachment (10 MiB). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** Maximum number of files attached to a single chat message. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 5

/** Maximum total attachment bytes stored inside one member-agent thread workspace (250 MiB). */
export const MAX_THREAD_FILE_BYTES = 250 * 1024 * 1024

/** Maximum characters of a text/code/JSON/CSV attachment inlined into a model turn prompt. */
export const MAX_INLINE_TEXT_CHARS = 100_000

/** Strict pattern for server-generated attachment ids (`file_<uuid>`). */
export const ATTACHMENT_ID_PATTERN = /^file_[A-Za-z0-9_-]{8,64}$/

const TEXT_MEDIA_TYPES = new Set([
	'text/plain',
	'text/markdown',
	'text/csv',
	'text/tab-separated-values',
	'text/xml',
	'text/css',
	'text/html',
	'text/javascript',
	'text/typescript',
	'text/x-python',
	'text/x-sh',
	'text/yaml',
	'text/x-yaml',
	'text/sql',
	'text/x-sql',
	'text/x-c',
	'text/x-c++',
	'text/x-java',
	'text/x-go',
	'text/x-rust',
	'text/x-swift',
	'application/json',
	'application/ld+json',
	'application/xml',
	'application/javascript',
	'application/typescript',
	'application/yaml',
	'application/x-yaml',
	'application/toml',
	'application/sql',
	'application/x-ndjson',
])

const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const AUDIO_MEDIA_TYPES = new Set([
	'audio/mpeg',
	'audio/wav',
	'audio/mp4',
	'audio/webm',
	'audio/ogg',
	'audio/aac',
])

const DOCUMENT_MEDIA_TYPES = new Set(['application/pdf'])

/** Media types allowed for chat attachments across upload, download, and model delivery. */
export const ALLOWED_ATTACHMENT_MEDIA_TYPES: ReadonlySet<string> = new Set([
	...IMAGE_MEDIA_TYPES,
	...DOCUMENT_MEDIA_TYPES,
	...AUDIO_MEDIA_TYPES,
	...TEXT_MEDIA_TYPES,
])

/** Media types safe to serve with `Content-Disposition: inline` (never HTML, SVG, or script). */
export const INLINE_SAFE_MEDIA_TYPES: ReadonlySet<string> = new Set([
	...IMAGE_MEDIA_TYPES,
	...DOCUMENT_MEDIA_TYPES,
	...AUDIO_MEDIA_TYPES,
])

const EXTENSION_MEDIA_TYPES: Readonly<Record<string, string>> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.pdf': 'application/pdf',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.m4a': 'audio/mp4',
	'.ogg': 'audio/ogg',
	'.aac': 'audio/aac',
	'.txt': 'text/plain',
	'.log': 'text/plain',
	'.md': 'text/markdown',
	'.markdown': 'text/markdown',
	'.csv': 'text/csv',
	'.tsv': 'text/tab-separated-values',
	'.json': 'application/json',
	'.jsonl': 'application/x-ndjson',
	'.ndjson': 'application/x-ndjson',
	'.xml': 'application/xml',
	'.yaml': 'application/yaml',
	'.yml': 'application/yaml',
	'.toml': 'application/toml',
	'.sql': 'application/sql',
	'.js': 'text/javascript',
	'.jsx': 'text/javascript',
	'.mjs': 'text/javascript',
	'.cjs': 'text/javascript',
	'.ts': 'text/typescript',
	'.tsx': 'text/typescript',
	'.py': 'text/x-python',
	'.sh': 'text/x-sh',
	'.bash': 'text/x-sh',
	'.zsh': 'text/x-sh',
	'.css': 'text/css',
	'.html': 'text/html',
	'.htm': 'text/html',
	'.c': 'text/x-c',
	'.h': 'text/x-c',
	'.cc': 'text/x-c++',
	'.cpp': 'text/x-c++',
	'.hpp': 'text/x-c++',
	'.java': 'text/x-java',
	'.go': 'text/x-go',
	'.rs': 'text/x-rust',
	'.swift': 'text/x-swift',
}

const MEDIA_TYPE_DEFAULT_EXT: Readonly<Record<string, string>> = {
	'image/png': '.png',
	'image/jpeg': '.jpg',
	'image/webp': '.webp',
	'image/gif': '.gif',
	'application/pdf': '.pdf',
	'audio/mpeg': '.mp3',
	'audio/wav': '.wav',
	'audio/mp4': '.m4a',
	'audio/webm': '.webm',
	'audio/ogg': '.ogg',
	'audio/aac': '.aac',
	'text/plain': '.txt',
	'text/markdown': '.md',
	'text/csv': '.csv',
	'text/tab-separated-values': '.tsv',
	'application/json': '.json',
	'application/ld+json': '.json',
	'application/x-ndjson': '.jsonl',
	'application/xml': '.xml',
	'text/xml': '.xml',
	'application/yaml': '.yaml',
	'application/x-yaml': '.yaml',
	'text/yaml': '.yaml',
	'text/x-yaml': '.yaml',
	'application/toml': '.toml',
	'application/sql': '.sql',
	'text/sql': '.sql',
	'text/x-sql': '.sql',
	'text/javascript': '.js',
	'application/javascript': '.js',
	'text/typescript': '.ts',
	'application/typescript': '.ts',
	'text/x-python': '.py',
	'text/x-sh': '.sh',
	'text/css': '.css',
	'text/html': '.html',
	'text/x-c': '.c',
	'text/x-c++': '.cpp',
	'text/x-java': '.java',
	'text/x-go': '.go',
	'text/x-rust': '.rs',
	'text/x-swift': '.swift',
}

const MEDIA_TYPE_ALIASES: Readonly<Record<string, string>> = {
	'image/jpg': 'image/jpeg',
	'audio/mp3': 'audio/mpeg',
	'audio/x-wav': 'audio/wav',
	'audio/x-m4a': 'audio/mp4',
	'text/x-markdown': 'text/markdown',
	'application/x-javascript': 'text/javascript',
	'text/json': 'application/json',
	'application/csv': 'text/csv',
}

/** HTML `<input accept>` value covering supported images, PDFs, audio, and text/code/data files. */
export const CHAT_FILE_ACCEPT = [
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/gif',
	'application/pdf',
	'audio/mpeg',
	'audio/wav',
	'audio/mp4',
	'audio/webm',
	'audio/ogg',
	'audio/aac',
	'text/plain',
	'text/markdown',
	'text/csv',
	'text/tab-separated-values',
	'application/json',
	...Object.keys(EXTENSION_MEDIA_TYPES),
].join(',')

/** Normalizes a MIME type string (lowercase, strips parameters like `; charset=utf-8`). */
export function normalizeMediaType(raw: string | null | undefined): string {
	if (!raw) return ''
	const base = raw.split(';', 1)[0]?.trim().toLowerCase() ?? ''
	return MEDIA_TYPE_ALIASES[base] ?? base
}

function fileExtensionOf(filename: string | null | undefined): string {
	if (!filename) return ''
	const base = filename.split(/[\\/]/).at(-1) ?? ''
	const dot = base.lastIndexOf('.')
	if (dot <= 0 || dot === base.length - 1) return ''
	return base.slice(dot).toLowerCase()
}

/**
 * Resolves a validated MIME type from a client's declared type and filename extension.
 * Returns `null` when the file type is not allowed.
 */
export function resolveAttachmentMediaType(options: {
	filename?: string | null
	declaredMediaType?: string | null
}): string | null {
	const declared = normalizeMediaType(options.declaredMediaType)
	if (declared && declared !== 'application/octet-stream') {
		if (ALLOWED_ATTACHMENT_MEDIA_TYPES.has(declared)) return declared
		// Some browsers label `.ts` as `video/mp2t`; prefer an allowed text/code extension when present.
		const byExt = EXTENSION_MEDIA_TYPES[fileExtensionOf(options.filename)]
		if (byExt && declared === 'video/mp2t') return byExt
		return null
	}
	const inferred = EXTENSION_MEDIA_TYPES[fileExtensionOf(options.filename)]
	return inferred && ALLOWED_ATTACHMENT_MEDIA_TYPES.has(inferred) ? inferred : null
}

/** Whether `mediaType` is a text/code/data file that should be decoded and inlined for models. */
export function isTextAttachmentMediaType(mediaType: string): boolean {
	const normalized = normalizeMediaType(mediaType)
	return TEXT_MEDIA_TYPES.has(normalized) || normalized.startsWith('text/')
}

/** Whether `mediaType` is a supported raster image. */
export function isImageAttachmentMediaType(mediaType: string): boolean {
	return IMAGE_MEDIA_TYPES.has(normalizeMediaType(mediaType))
}

/** Whether `mediaType` is safe to serve with `Content-Disposition: inline`. */
export function isInlineSafeMediaType(mediaType: string): boolean {
	return INLINE_SAFE_MEDIA_TYPES.has(normalizeMediaType(mediaType))
}

/** Whether `id` matches the server-generated attachment id format. */
export function isValidAttachmentId(id: string): boolean {
	return ATTACHMENT_ID_PATTERN.test(id)
}

/**
 * Produces a safe, single-segment filename with no path traversal, control characters, or quotes.
 */
export function sanitizeAttachmentFilename(
	raw: string | null | undefined,
	mediaType: string,
): string {
	const fallbackExt = MEDIA_TYPE_DEFAULT_EXT[normalizeMediaType(mediaType)] ?? '.bin'
	const leaf = (raw ?? '')
		.split(/[\\/]/)
		.at(-1)
		?.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
		.replace(/["'<>:|?*]/g, '')
		.replace(/\s+/g, ' ')
		.trim()

	if (!leaf || leaf === '.' || leaf === '..') {
		return `attachment${fallbackExt}`
	}

	// Keep the extension intact when truncating long filenames.
	const maxLen = 120
	if (leaf.length <= maxLen) return leaf
	const dot = leaf.lastIndexOf('.')
	if (dot > 0 && leaf.length - dot <= 16) {
		const ext = leaf.slice(dot)
		const stem = leaf.slice(0, Math.max(1, maxLen - ext.length)).trimEnd()
		return `${stem || 'attachment'}${ext}`
	}
	return leaf.slice(0, maxLen).trimEnd() || `attachment${fallbackExt}`
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
	if (bytes.byteLength < prefix.length) return false
	for (let i = 0; i < prefix.length; i++) {
		if (bytes[i] !== prefix[i]) return false
	}
	return true
}

const FATAL_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
const UTF8_ENCODER = new TextEncoder()
const BASE64_WHITESPACE_RE = /\s/

function matchesBinarySignature(bytes: Uint8Array, mediaType: string): boolean {
	switch (mediaType) {
		case 'image/png':
			return startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
		case 'image/jpeg':
			return startsWithBytes(bytes, [0xff, 0xd8, 0xff])
		case 'image/gif':
			return (
				startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
				startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
			)
		case 'image/webp':
			return (
				bytes.byteLength >= 12 &&
				startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
				bytes[8] === 0x57 &&
				bytes[9] === 0x45 &&
				bytes[10] === 0x42 &&
				bytes[11] === 0x50
			)
		case 'application/pdf':
			return startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])
		default:
			return true
	}
}

/**
 * Validates file size and content integrity (magic bytes for raster images/PDF, valid UTF-8 without NUL for text).
 */
export function validateAttachmentBytes(options: {
	bytes: Uint8Array
	mediaType: string
}): { ok: true } | { ok: false; message: string } {
	const { bytes } = options
	const mediaType = normalizeMediaType(options.mediaType)
	if (!ALLOWED_ATTACHMENT_MEDIA_TYPES.has(mediaType)) {
		return { ok: false, message: `Unsupported file type: ${options.mediaType || 'unknown'}.` }
	}
	if (bytes.byteLength === 0) {
		return { ok: false, message: 'File is empty.' }
	}
	if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
		return {
			ok: false,
			message: `File exceeds the ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)} limit.`,
		}
	}
	if (!matchesBinarySignature(bytes, mediaType)) {
		return {
			ok: false,
			message: `File contents do not match the declared type (${mediaType}).`,
		}
	}
	if (isTextAttachmentMediaType(mediaType)) {
		for (let i = 0; i < bytes.byteLength; i++) {
			if (bytes[i] === 0x00) {
				return { ok: false, message: 'Text file appears to contain binary data.' }
			}
		}
		try {
			FATAL_UTF8_DECODER.decode(bytes)
		} catch {
			return { ok: false, message: 'Text file must be valid UTF-8.' }
		}
	}
	return { ok: true }
}

/**
 * Builds a safe RFC 5987 `Content-Disposition` header. Forces `attachment` unless the media type is
 * explicitly inline-safe (raster images, PDF, audio) and `forceDownload` is false.
 */
export function contentDispositionHeader(options: {
	filename: string
	mediaType: string
	forceDownload?: boolean
}): string {
	const safeName = sanitizeAttachmentFilename(options.filename, options.mediaType)
	const disposition =
		!options.forceDownload && isInlineSafeMediaType(options.mediaType) ? 'inline' : 'attachment'
	const asciiFallback = safeName
		.replace(/[^\x20-\x7e]/g, '_')
		.replace(/["\\;]/g, '_')
		.trim()
	const encoded = encodeURIComponent(safeName).replace(
		/[!'()*]/g,
		(ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
	)
	return `${disposition}; filename="${asciiFallback || 'attachment'}"; filename*=UTF-8''${encoded}`
}

/** Path for a stored attachment under `/api/v1`. */
export function buildAgentFilePath(options: {
	orgId: string
	agentId: string
	fileId: string
}): string {
	return `/api/v1/orgs/${encodeURIComponent(options.orgId)}/agents/${encodeURIComponent(options.agentId)}/files/${encodeURIComponent(options.fileId)}`
}

/** Absolute download URL for a stored attachment. */
export function buildAgentFileUrl(options: {
	origin: string
	orgId: string
	agentId: string
	fileId: string
}): string {
	let end = options.origin.length
	while (end > 0 && options.origin.charCodeAt(end - 1) === 47) end--
	const base = end === options.origin.length ? options.origin : options.origin.slice(0, end)
	return `${base}${buildAgentFilePath(options)}`
}

const AGENT_FILE_PATH_RE = /^\/api\/v1\/orgs\/([^/]+)\/agents\/([^/]+)\/files\/([^/]+)$/

/** Parses a Hare agent-file URL (absolute or path-only) into its `{ orgId, agentId, fileId }` triple. */
export function parseAgentFileUrl(
	rawUrl: string,
): { orgId: string; agentId: string; fileId: string } | null {
	let pathname: string
	if (rawUrl.startsWith('/')) {
		pathname = rawUrl.split('?', 1)[0] ?? ''
	} else {
		try {
			const parsed = new URL(rawUrl)
			if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
			pathname = parsed.pathname
		} catch {
			return null
		}
	}
	const match = AGENT_FILE_PATH_RE.exec(pathname)
	if (!match) return null
	try {
		const orgId = decodeURIComponent(match[1] ?? '')
		const agentId = decodeURIComponent(match[2] ?? '')
		const fileId = decodeURIComponent(match[3] ?? '')
		if (!orgId || !agentId || !isValidAttachmentId(fileId)) return null
		return { orgId, agentId, fileId }
	} catch {
		return null
	}
}

/** Human-readable byte size (`512 B`, `14.2 KB`, `2.4 MB`). */
export function formatAttachmentSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
	if (bytes < 1024) return `${Math.round(bytes)} B`
	const scale = (value: number) => (value >= 100 ? Math.round(value) : Number(value.toFixed(1)))
	if (bytes < 1024 * 1024) {
		const kb = scale(bytes / 1024)
		// A size just under a megabyte rounds to `1024 KB`; show it as the megabyte it is.
		if (kb < 1024) return `${kb} KB`
	}
	return `${scale(bytes / (1024 * 1024))} MB`
}

/** Encodes bytes to standard base64 in chunks so large files never overflow the JS call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
	const chunkSize = 0x8000
	let binary = ''
	for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
		const slice = bytes.subarray(offset, offset + chunkSize)
		binary += String.fromCharCode(...slice)
	}
	return btoa(binary)
}

/** Decodes a standard base64 string into bytes, rejecting payloads over `maxBytes` before decoding. */
export function base64ToBytes(base64: string, maxBytes = MAX_ATTACHMENT_BYTES): Uint8Array {
	const compact = BASE64_WHITESPACE_RE.test(base64) ? base64.replace(/\s+/g, '') : base64
	if (compact.length === 0) return new Uint8Array(0)
	if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
		throw new Error('Invalid base64 file content.')
	}
	const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0
	const expectedBytes = (compact.length / 4) * 3 - padding
	if (expectedBytes > maxBytes) {
		throw new Error(`File exceeds the ${formatAttachmentSize(maxBytes)} limit.`)
	}
	const binary = atob(compact)
	const out = new Uint8Array(binary.length)
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i)
	}
	return out
}

/** Decodes an RFC 2397 `data:` URL into bytes and normalized media type, or `null` when malformed. */
export function decodeDataUrl(
	url: string,
	maxBytes = MAX_ATTACHMENT_BYTES,
): { bytes: Uint8Array; mediaType: string } | null {
	if (!url.startsWith('data:')) return null
	const comma = url.indexOf(',')
	if (comma === -1) return null
	const header = url.slice(5, comma)
	const isBase64 = /;base64$/i.test(header)
	const mediaType = normalizeMediaType(header.replace(/;base64$/i, '')) || 'text/plain'
	const payload = url.slice(comma + 1)
	try {
		if (isBase64) {
			return { bytes: base64ToBytes(payload, maxBytes), mediaType }
		}
		const decoded = UTF8_ENCODER.encode(decodeURIComponent(payload))
		if (decoded.byteLength > maxBytes) return null
		return { bytes: decoded, mediaType }
	} catch {
		return null
	}
}
