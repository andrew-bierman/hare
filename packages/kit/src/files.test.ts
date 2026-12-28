import { describe, expect, it } from 'vitest'
import {
	base64ToBytes,
	buildAgentFilePath,
	buildAgentFileUrl,
	bytesToBase64,
	contentDispositionHeader,
	decodeDataUrl,
	formatAttachmentSize,
	isInlineSafeMediaType,
	isTextAttachmentMediaType,
	isValidAttachmentId,
	MAX_ATTACHMENT_BYTES,
	parseAgentFileUrl,
	resolveAttachmentMediaType,
	sanitizeAttachmentFilename,
	validateAttachmentBytes,
} from './files'

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n')

describe('attachment file helpers', () => {
	it('resolves allowed media types and infers missing types from extensions', () => {
		expect(
			resolveAttachmentMediaType({
				filename: 'photo.png',
				declaredMediaType: 'image/png',
			}),
		).toBe('image/png')
		expect(
			resolveAttachmentMediaType({
				filename: 'notes.md',
				declaredMediaType: '',
			}),
		).toBe('text/markdown')
		expect(
			resolveAttachmentMediaType({
				filename: 'data.csv',
				declaredMediaType: 'application/octet-stream',
			}),
		).toBe('text/csv')
		expect(
			resolveAttachmentMediaType({
				filename: 'index.ts',
				declaredMediaType: 'video/mp2t',
			}),
		).toBe('text/typescript')
		expect(
			resolveAttachmentMediaType({
				filename: 'vector.svg',
				declaredMediaType: 'image/svg+xml',
			}),
		).toBeNull()
		expect(
			resolveAttachmentMediaType({
				filename: 'malware.exe',
				declaredMediaType: 'application/x-msdownload',
			}),
		).toBeNull()
	})

	it('validates magic bytes, UTF-8 text integrity, and size bounds', () => {
		expect(validateAttachmentBytes({ bytes: PNG_HEADER, mediaType: 'image/png' })).toEqual({
			ok: true,
		})
		expect(
			validateAttachmentBytes({
				bytes: new TextEncoder().encode('<html>not a png</html>'),
				mediaType: 'image/png',
			}),
		).toEqual({
			ok: false,
			message: 'File contents do not match the declared type (image/png).',
		})
		expect(validateAttachmentBytes({ bytes: PDF_BYTES, mediaType: 'application/pdf' })).toEqual({
			ok: true,
		})
		expect(
			validateAttachmentBytes({
				bytes: new TextEncoder().encode('a,b\n1,2\n'),
				mediaType: 'text/csv',
			}),
		).toEqual({ ok: true })
		expect(
			validateAttachmentBytes({
				bytes: new Uint8Array([0x61, 0x00, 0x62]),
				mediaType: 'text/plain',
			}),
		).toEqual({ ok: false, message: 'Text file appears to contain binary data.' })
		expect(
			validateAttachmentBytes({
				bytes: new Uint8Array(0),
				mediaType: 'text/plain',
			}),
		).toEqual({ ok: false, message: 'File is empty.' })
		expect(
			validateAttachmentBytes({
				bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
				mediaType: 'text/plain',
			}),
		).toEqual({ ok: false, message: 'File exceeds the 10 MB limit.' })
	})

	it('sanitizes filenames and builds safe Content-Disposition headers', () => {
		expect(sanitizeAttachmentFilename('../../etc/passwd\r\n"evil".txt', 'text/plain')).toBe(
			'passwdevil.txt',
		)
		expect(sanitizeAttachmentFilename('', 'application/pdf')).toBe('attachment.pdf')
		expect(contentDispositionHeader({ filename: 'shot.png', mediaType: 'image/png' })).toBe(
			'inline; filename="shot.png"; filename*=UTF-8\'\'shot.png',
		)
		expect(
			contentDispositionHeader({
				filename: 'shot.png',
				mediaType: 'image/png',
				forceDownload: true,
			}),
		).toBe('attachment; filename="shot.png"; filename*=UTF-8\'\'shot.png')
		// HTML and text are never served inline.
		expect(isInlineSafeMediaType('text/html')).toBe(false)
		expect(isTextAttachmentMediaType('application/json')).toBe(true)
		expect(contentDispositionHeader({ filename: 'index.html', mediaType: 'text/html' })).toBe(
			'attachment; filename="index.html"; filename*=UTF-8\'\'index.html',
		)
	})

	it('builds and parses Hare agent file URLs safely', () => {
		const fileId = 'file_12345678-1234-1234-1234-1234567890ab'
		expect(isValidAttachmentId(fileId)).toBe(true)
		expect(isValidAttachmentId('../etc')).toBe(false)
		const path = buildAgentFilePath({ orgId: 'org_1', agentId: 'agent_2', fileId })
		const url = buildAgentFileUrl({
			origin: 'https://hare.test/',
			orgId: 'org_1',
			agentId: 'agent_2',
			fileId,
		})
		expect(url).toBe(`https://hare.test${path}`)
		expect(parseAgentFileUrl(url)).toEqual({ orgId: 'org_1', agentId: 'agent_2', fileId })
		expect(parseAgentFileUrl(path)).toEqual({ orgId: 'org_1', agentId: 'agent_2', fileId })
		expect(parseAgentFileUrl('https://evil.example/other')).toBeNull()
	})

	it('round-trips base64, decodes data URLs, and formats sizes', () => {
		const raw = new TextEncoder().encode('hello, world!')
		expect(base64ToBytes(bytesToBase64(raw))).toEqual(raw)
		expect(decodeDataUrl(`data:text/plain;base64,${bytesToBase64(raw)}`)).toEqual({
			bytes: raw,
			mediaType: 'text/plain',
		})
		expect(formatAttachmentSize(512)).toBe('512 B')
		expect(formatAttachmentSize(1536)).toBe('1.5 KB')
		expect(formatAttachmentSize(2 * 1024 * 1024)).toBe('2 MB')
	})

	it('formats a size that rounds up to the next unit in that unit', () => {
		expect(formatAttachmentSize(1024 * 1024 - 1)).toBe('1 MB')
		expect(formatAttachmentSize(1024 * 1024 - 600)).toBe('1023 KB')
		expect(formatAttachmentSize(1024 * 1024)).toBe('1 MB')
		expect(formatAttachmentSize(-1)).toBe('0 B')
	})
})
