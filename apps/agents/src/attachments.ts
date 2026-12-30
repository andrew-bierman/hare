// Resolves user `FilePart` attachments in `ModelMessage[]` before a turn runs:
// - Hare-stored files are read directly from the member's Durable Object workspace (zero network hops).
// - Text/code/JSON/CSV/Markdown files are decoded and inlined as structured text blocks so every model
//   (Workers AI, OpenAI, Anthropic, Google, BYOK) can read them without unsupported-MIME rejections.
// - Raster images, PDFs, and audio are passed as inline `Uint8Array` bytes so AI SDK never fetches them
//   over HTTP, preserving `providerOptions` (e.g. `google.file_slicing`).
// - Arbitrary external HTTP(S) URLs are omitted to prevent SSRF via AI SDK's `downloadAssets`.
import {
	decodeDataUrl,
	isTextAttachmentMediaType,
	MAX_INLINE_TEXT_CHARS,
	normalizeMediaType,
	parseAgentFileUrl,
	resolveAttachmentMediaType,
} from '@hare/kit'
import type { FilePart, ModelMessage, TextPart } from 'ai'

export interface ResolvedStoredAttachment {
	id: string
	filename: string
	mediaType: string
	size: number
	workspacePath: string
	bytes: Uint8Array
}

export type AttachmentReader = (fileId: string) => Promise<ResolvedStoredAttachment | null>

type UserPart = Exclude<Extract<ModelMessage, { role: 'user' }>['content'], string>[number]

const ATTR_ESCAPE_RE = /[&"<>]/g
const ATTR_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'"': '&quot;',
	'<': '&lt;',
	'>': '&gt;',
}

function escapeAttr(value: string): string {
	return value.replace(ATTR_ESCAPE_RE, (ch) => ATTR_ESCAPES[ch])
}

function extractUrlFromFileData(data: unknown): string | null {
	if (data instanceof URL) return data.toString()
	if (typeof data === 'string') {
		if (
			data.startsWith('http://') ||
			data.startsWith('https://') ||
			data.startsWith('data:') ||
			data.startsWith('/')
		) {
			return data
		}
		return null
	}
	if (data && typeof data === 'object' && 'type' in data) {
		const tagged = data as { type?: unknown; url?: unknown }
		if (tagged.type === 'url') {
			if (tagged.url instanceof URL) return tagged.url.toString()
			if (typeof tagged.url === 'string') return tagged.url
		}
	}
	return null
}

/**
 * Cuts to `limit` UTF-16 units, dropping one more rather than leaving half a surrogate pair behind: a lone
 * surrogate would reach the provider as invalid text in the request body.
 */
function cutWellFormed(text: string, limit: number): string {
	if (text.length <= limit) return text
	const last = text.charCodeAt(limit - 1)
	const next = text.charCodeAt(limit)
	const splitsPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
	return text.slice(0, splitsPair ? limit - 1 : limit)
}

const utf8Decoder = new TextDecoder('utf-8')

function formatTextAttachment(options: {
	filename: string
	mediaType: string
	bytes: Uint8Array
	workspacePath?: string
	workspaceEnabled: boolean
}): TextPart {
	const { filename, mediaType, bytes, workspacePath, workspaceEnabled } = options
	const decoded = utf8Decoder.decode(bytes)
	const truncated = decoded.length > MAX_INLINE_TEXT_CHARS
	const body = cutWellFormed(decoded, MAX_INLINE_TEXT_CHARS)
	const cut = decoded.length - body.length
	const workspaceAttr =
		workspaceEnabled && workspacePath ? ` workspace_path="${escapeAttr(workspacePath)}"` : ''
	const suffix = truncated
		? workspaceEnabled && workspacePath
			? `\n[... truncated ${cut} characters; full file is available at ${workspacePath}.]`
			: `\n[... truncated; showing first ${body.length} of ${decoded.length} characters.]`
		: ''
	return {
		type: 'text',
		text: `<attached_file name="${escapeAttr(filename)}" media_type="${escapeAttr(mediaType)}" bytes="${bytes.byteLength}"${workspaceAttr}>\n${body}${suffix}\n</attached_file>`,
	}
}

function buildResolvedParts(options: {
	bytes: Uint8Array
	filename: string
	mediaType: string
	workspacePath?: string
	workspaceEnabled: boolean
	providerOptions?: FilePart['providerOptions']
}): UserPart[] {
	const { bytes, filename, mediaType, workspacePath, workspaceEnabled, providerOptions } = options
	if (isTextAttachmentMediaType(mediaType)) {
		return [
			formatTextAttachment({
				filename,
				mediaType,
				bytes,
				workspacePath,
				workspaceEnabled,
			}),
		]
	}
	const filePart: FilePart = {
		type: 'file',
		data: bytes,
		mediaType,
		...(filename ? { filename } : {}),
		...(providerOptions ? { providerOptions } : {}),
	}
	if (workspaceEnabled && workspacePath) {
		return [
			filePart,
			{
				type: 'text',
				text: `[Attached file "${filename}" (${mediaType}, ${bytes.byteLength} bytes) is also available in the workspace at ${workspacePath}.]`,
			},
		]
	}
	return [filePart]
}

async function resolveUserFilePart(options: {
	part: FilePart
	orgId: string
	agentId: string
	workspaceEnabled: boolean
	readFile: AttachmentReader
}): Promise<{ parts: UserPart[]; changed: boolean }> {
	const { part, orgId, agentId, workspaceEnabled, readFile } = options
	const rawUrl = extractUrlFromFileData(part.data)
	if (rawUrl === null) {
		return { parts: [part], changed: false }
	}

	const parsedHare = parseAgentFileUrl(rawUrl)
	if (parsedHare) {
		if (parsedHare.orgId !== orgId || parsedHare.agentId !== agentId) {
			return {
				parts: [
					{
						type: 'text',
						text: `[Attached file "${part.filename ?? parsedHare.fileId}" belongs to another agent and was omitted.]`,
					},
				],
				changed: true,
			}
		}
		const stored = await readFile(parsedHare.fileId)
		if (!stored) {
			return {
				parts: [
					{
						type: 'text',
						text: `[Attached file "${part.filename ?? parsedHare.fileId}" is no longer available.]`,
					},
				],
				changed: true,
			}
		}
		return {
			parts: buildResolvedParts({
				bytes: stored.bytes,
				filename: stored.filename,
				mediaType: stored.mediaType,
				workspacePath: stored.workspacePath,
				workspaceEnabled,
				providerOptions: part.providerOptions,
			}),
			changed: true,
		}
	}

	if (rawUrl.startsWith('data:')) {
		const decoded = decodeDataUrl(rawUrl)
		if (!decoded) {
			return {
				parts: [
					{
						type: 'text',
						text: `[Attached file "${part.filename ?? 'attachment'}" could not be decoded.]`,
					},
				],
				changed: true,
			}
		}
		const mediaType =
			resolveAttachmentMediaType({
				filename: part.filename,
				declaredMediaType: part.mediaType || decoded.mediaType,
			}) ??
			(normalizeMediaType(part.mediaType) || decoded.mediaType)
		return {
			parts: buildResolvedParts({
				bytes: decoded.bytes,
				filename: part.filename ?? 'attachment',
				mediaType,
				workspaceEnabled,
				providerOptions: part.providerOptions,
			}),
			changed: true,
		}
	}

	// Refuse arbitrary external URLs so AI SDK's `downloadAssets` cannot be used for SSRF.
	return {
		parts: [
			{
				type: 'text',
				text: `[External attachment URL for "${part.filename ?? 'file'}" was omitted for security. Upload the file directly to attach it.]`,
			},
		],
		changed: true,
	}
}

function hasUserFilePart(message: ModelMessage): boolean {
	if (message.role !== 'user' || typeof message.content === 'string') return false
	for (const part of message.content) {
		if (part.type === 'file') return true
	}
	return false
}

/**
 * Rewrites user `file` parts in `messages` into model-ready inline bytes or text blocks.
 * Returns `{ changed: false, messages }` when no message contained a resolvable file part.
 */
export async function resolveModelMessageAttachments(options: {
	messages: ModelMessage[]
	orgId: string
	agentId: string
	workspaceEnabled: boolean
	readFile: AttachmentReader
}): Promise<{ messages: ModelMessage[]; changed: boolean }> {
	const { messages, orgId, agentId, workspaceEnabled, readFile } = options
	if (!messages.some(hasUserFilePart)) {
		return { messages, changed: false }
	}
	let anyChanged = false
	const inFlightReads = new Map<string, Promise<ResolvedStoredAttachment | null>>()
	const readFileDeduped: AttachmentReader = (fileId) => {
		let pending = inFlightReads.get(fileId)
		if (!pending) {
			pending = readFile(fileId)
			inFlightReads.set(fileId, pending)
		}
		return pending
	}

	const nextMessages = await Promise.all(
		messages.map(async (message): Promise<ModelMessage> => {
			if (message.role !== 'user' || typeof message.content === 'string') {
				return message
			}
			const content = message.content
			const fileIndices: number[] = []
			for (let i = 0; i < content.length; i++) {
				if (content[i].type === 'file') fileIndices.push(i)
			}
			if (fileIndices.length === 0) return message
			const resolvedFiles = await Promise.all(
				fileIndices.map((idx) =>
					resolveUserFilePart({
						part: content[idx] as FilePart,
						orgId,
						agentId,
						workspaceEnabled,
						readFile: readFileDeduped,
					}),
				),
			)
			let messageChanged = false
			for (const r of resolvedFiles) {
				if (r.changed) {
					messageChanged = true
					break
				}
			}
			if (!messageChanged) return message
			anyChanged = true
			const nextContent: UserPart[] = []
			let fileCursor = 0
			for (let i = 0; i < content.length; i++) {
				if (fileCursor < fileIndices.length && fileIndices[fileCursor] === i) {
					for (const part of resolvedFiles[fileCursor].parts) nextContent.push(part)
					fileCursor++
				} else {
					nextContent.push(content[i])
				}
			}
			return { ...message, content: nextContent }
		}),
	)

	return { messages: anyChanged ? nextMessages : messages, changed: anyChanged }
}
