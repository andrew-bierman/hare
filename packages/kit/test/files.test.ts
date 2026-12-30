import { describe, expect, it } from 'vitest'
import {
	base64ToBytes,
	bytesToBase64,
	contentDispositionHeader,
	decodeDataUrl,
	normalizeMediaType,
	parseAgentFileUrl,
	resolveAttachmentMediaType,
	sanitizeAttachmentFilename,
	validateAttachmentBytes,
} from '../src/files'

describe('files helpers', () => {
	it('normalizes media types without splitting arrays and maps aliases', () => {
		expect(normalizeMediaType('Text/Plain; charset=utf-8')).toBe('text/plain')
		expect(normalizeMediaType('image/jpg')).toBe('image/jpeg')
		expect(normalizeMediaType('  application/json ; boundary=1 ')).toBe('application/json')
		expect(normalizeMediaType(null)).toBe('')
		expect(
			resolveAttachmentMediaType({
				filename: 'dir\\sub/index.ts',
				declaredMediaType: 'video/mp2t',
			}),
		).toBe('text/typescript')
	})

	it('sanitizes filenames with control/bidi characters, path separators, and unsafe symbols', () => {
		expect(sanitizeAttachmentFilename('../../secret\u202e/bad\x00"name*.txt', 'text/plain')).toBe(
			'badname.txt',
		)
		expect(sanitizeAttachmentFilename('report;v1 "final" café.pdf', 'application/pdf')).toBe(
			'report;v1 final café.pdf',
		)
		expect(
			contentDispositionHeader({
				filename: 'report;v1 "final" café.pdf',
				mediaType: 'application/pdf',
			}),
		).toContain('inline; filename="report_v1 final caf_.pdf"')
	})

	it('validates binary magic signatures and detects NUL bytes in text files', () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
		expect(validateAttachmentBytes({ bytes: png, mediaType: 'image/png' })).toEqual({ ok: true })
		expect(
			validateAttachmentBytes({ bytes: new Uint8Array([1, 2, 3, 4]), mediaType: 'image/png' }).ok,
		).toBe(false)

		const cleanText = new TextEncoder().encode('hello world\nline 2')
		expect(validateAttachmentBytes({ bytes: cleanText, mediaType: 'text/plain' })).toEqual({
			ok: true,
		})
		const nulText = new Uint8Array([0x61, 0x62, 0x00, 0x63])
		expect(validateAttachmentBytes({ bytes: nulText, mediaType: 'text/plain' })).toEqual({
			ok: false,
			message: 'Text file appears to contain binary data.',
		})
	})

	it('parses agent file URLs and fast-rejects non-file URLs', () => {
		expect(parseAgentFileUrl('https://hare.example.com/health')).toBeNull()
		expect(parseAgentFileUrl('/api/v1/orgs/o1/agents/a1/files/file_abcdefgh12?dl=1')).toEqual({
			orgId: 'o1',
			agentId: 'a1',
			fileId: 'file_abcdefgh12',
		})
		expect(
			parseAgentFileUrl('https://hare.example.com/api/v1/orgs/o1/agents/a1/files/file_abcdefgh12'),
		).toEqual({
			orgId: 'o1',
			agentId: 'a1',
			fileId: 'file_abcdefgh12',
		})
	})

	it('round-trips base64 and data URLs', () => {
		const raw = new Uint8Array([1, 2, 3, 250, 251, 252])
		const encoded = bytesToBase64(raw)
		expect(base64ToBytes(encoded)).toEqual(raw)
		const decoded = decodeDataUrl(`data:application/octet-stream;BASE64,${encoded}`)
		expect(decoded).toEqual({ bytes: raw, mediaType: 'application/octet-stream' })
	})
})
