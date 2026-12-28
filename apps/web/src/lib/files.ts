// Browser-side chat attachment upload and download URL helpers.
import {
	formatAttachmentSize,
	MAX_ATTACHMENT_BYTES,
	parseAgentFileUrl,
	resolveAttachmentMediaType,
} from '@hare/kit/browser'
import type { FileUIPart } from 'ai'

export interface UploadedChatFile {
	id: string
	filename: string
	mediaType: string
	size: number
	url: string
	workspacePath: string
	createdAt: string
}

/** Uploads a `File` or `Blob` via `multipart/form-data` to the org-scoped agent file endpoint. */
export async function uploadChatFile(options: {
	orgId: string
	agentId: string
	file: File | Blob
	filename?: string
	mediaType?: string
	fetcher?: typeof fetch
}): Promise<UploadedChatFile> {
	const { orgId, agentId, file, fetcher = fetch } = options
	if (!orgId) {
		throw new Error('Select an organization before uploading files.')
	}
	const filename =
		options.filename?.trim() ||
		(file instanceof File && file.name.trim() ? file.name : 'attachment')
	const declaredMediaType = options.mediaType?.trim() || file.type || ''
	const mediaType = resolveAttachmentMediaType({ filename, declaredMediaType })
	if (!mediaType) {
		throw new Error(
			`Unsupported file type for "${filename}". Upload images (PNG, JPEG, WebP, GIF), PDFs, audio, or text/code/JSON/CSV files.`,
		)
	}
	if (file.size === 0) {
		throw new Error(`"${filename}" is empty.`)
	}
	if (file.size > MAX_ATTACHMENT_BYTES) {
		throw new Error(
			`"${filename}" exceeds the ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)} limit.`,
		)
	}

	const form = new FormData()
	form.append('file', file, filename)
	form.append('filename', filename)
	form.append('mediaType', mediaType)

	const endpoint = `/api/v1/orgs/${encodeURIComponent(orgId)}/agents/${encodeURIComponent(agentId)}/files`
	const response = await fetcher(endpoint, {
		method: 'POST',
		body: form,
		credentials: 'same-origin',
	})

	if (!response.ok) {
		let message = `Could not upload "${filename}" (HTTP ${response.status}).`
		try {
			const payload = (await response.json()) as { message?: unknown }
			if (typeof payload.message === 'string' && payload.message.trim()) {
				message = payload.message
			}
		} catch {
			// Fall back to HTTP status message.
		}
		throw new Error(message)
	}

	return (await response.json()) as UploadedChatFile
}

/**
 * Ensures a `FileUIPart` from the chat composer is uploaded to Hare and returns its canonical
 * server-backed `FileUIPart`. Already-uploaded parts for this org/agent pass through unchanged.
 */
export async function uploadFilePart(options: {
	orgId: string
	agentId: string
	part: FileUIPart
	fetcher?: typeof fetch
}): Promise<FileUIPart> {
	const { orgId, agentId, part, fetcher = fetch } = options
	const existing = parseAgentFileUrl(part.url)
	if (existing && existing.orgId === orgId && existing.agentId === agentId) {
		return part
	}
	const blobResponse = await fetcher(part.url)
	if (!blobResponse.ok) {
		throw new Error(`Could not read "${part.filename ?? 'attachment'}" before upload.`)
	}
	const blob = await blobResponse.blob()
	const uploaded = await uploadChatFile({
		orgId,
		agentId,
		file: blob,
		filename: part.filename,
		mediaType: part.mediaType || blob.type,
		fetcher,
	})
	return {
		type: 'file',
		url: uploaded.url,
		mediaType: uploaded.mediaType,
		filename: uploaded.filename,
	}
}

/** Returns a direct download URL (`?download=1` for Hare-stored attachments). */
export function fileDownloadUrl(rawUrl: string): string {
	if (!parseAgentFileUrl(rawUrl)) return rawUrl
	try {
		const isRelative = rawUrl.startsWith('/')
		const url = new URL(rawUrl, 'https://hare.local')
		url.searchParams.set('download', '1')
		return isRelative ? `${url.pathname}${url.search}` : url.toString()
	} catch {
		return rawUrl
	}
}
