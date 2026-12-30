import { buildAgentFileUrl, bytesToBase64, MAX_INLINE_TEXT_CHARS } from '@hare/kit'
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { type ResolvedStoredAttachment, resolveModelMessageAttachments } from '../src/attachments'

const ORIGIN = 'https://hare.test'
const ORG_ID = 'org-1'
const AGENT_ID = 'agent-1'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\nhello\n')
const CSV_BYTES = new TextEncoder().encode('id,name\n1,Hare\n')

function makeStored(overrides: Partial<ResolvedStoredAttachment>): ResolvedStoredAttachment {
	const id = overrides.id ?? 'file_11111111-1111-1111-1111-111111111111'
	const filename = overrides.filename ?? 'file.txt'
	return {
		id,
		filename,
		mediaType: overrides.mediaType ?? 'text/plain',
		size: overrides.bytes?.byteLength ?? 0,
		workspacePath: overrides.workspacePath ?? `/workspace/uploads/${id}/${filename}`,
		bytes: overrides.bytes ?? new Uint8Array(),
	}
}

describe('resolveModelMessageAttachments', () => {
	it('returns messages untouched when no file parts are present', async () => {
		const messages: ModelMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
		const resolved = await resolveModelMessageAttachments({
			messages,
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: false,
			readFile: async () => null,
		})
		expect(resolved.changed).toBe(false)
		expect(resolved.messages).toBe(messages)
	})

	it('inlines stored images and PDFs as Uint8Array bytes and preserves providerOptions', async () => {
		const pngId = 'file_11111111-1111-1111-1111-111111111111'
		const pdfId = 'file_22222222-2222-2222-2222-222222222222'
		const store = new Map<string, ResolvedStoredAttachment>([
			[
				pngId,
				makeStored({ id: pngId, filename: 'shot.png', mediaType: 'image/png', bytes: PNG_BYTES }),
			],
			[
				pdfId,
				makeStored({
					id: pdfId,
					filename: 'doc.pdf',
					mediaType: 'application/pdf',
					bytes: PDF_BYTES,
				}),
			],
		])
		const messages: ModelMessage[] = [
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'Inspect these' },
					{
						type: 'file',
						data: new URL(
							buildAgentFileUrl({
								origin: ORIGIN,
								orgId: ORG_ID,
								agentId: AGENT_ID,
								fileId: pngId,
							}),
						),
						mediaType: 'image/png',
						filename: 'shot.png',
					},
					{
						type: 'file',
						data: new URL(
							buildAgentFileUrl({
								origin: ORIGIN,
								orgId: ORG_ID,
								agentId: AGENT_ID,
								fileId: pdfId,
							}),
						),
						mediaType: 'application/pdf',
						filename: 'doc.pdf',
						providerOptions: { google: { file_slicing: { start_page: 1, end_page: 2 } } },
					},
				],
			},
		]

		const resolved = await resolveModelMessageAttachments({
			messages,
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: true,
			readFile: async (id) => store.get(id) ?? null,
		})
		expect(resolved.changed).toBe(true)
		const parts = (resolved.messages[0] as Extract<ModelMessage, { role: 'user' }>).content
		expect(Array.isArray(parts)).toBe(true)
		if (!Array.isArray(parts)) return
		expect(parts[0]).toEqual({ type: 'text', text: 'Inspect these' })
		expect(parts[1]).toEqual({
			type: 'file',
			data: PNG_BYTES,
			mediaType: 'image/png',
			filename: 'shot.png',
		})
		expect(parts[2]).toEqual({
			type: 'text',
			text: `[Attached file "shot.png" (image/png, ${PNG_BYTES.byteLength} bytes) is also available in the workspace at /workspace/uploads/${pngId}/shot.png.]`,
		})
		expect(parts[3]).toEqual({
			type: 'file',
			data: PDF_BYTES,
			mediaType: 'application/pdf',
			filename: 'doc.pdf',
			providerOptions: { google: { file_slicing: { start_page: 1, end_page: 2 } } },
		})
	})

	it('inlines CSV/JSON/code attachments as structured text and truncates huge files safely', async () => {
		const csvId = 'file_33333333-3333-3333-3333-333333333333'
		const bigId = 'file_44444444-4444-4444-4444-444444444444'
		const bigText = 'a'.repeat(MAX_INLINE_TEXT_CHARS + 500)
		const store = new Map<string, ResolvedStoredAttachment>([
			[
				csvId,
				makeStored({ id: csvId, filename: 'data.csv', mediaType: 'text/csv', bytes: CSV_BYTES }),
			],
			[
				bigId,
				makeStored({
					id: bigId,
					filename: 'huge.log',
					mediaType: 'text/plain',
					bytes: new TextEncoder().encode(bigText),
				}),
			],
		])
		const messages: ModelMessage[] = [
			{
				role: 'user',
				content: [
					{
						type: 'file',
						data: new URL(
							buildAgentFileUrl({
								origin: ORIGIN,
								orgId: ORG_ID,
								agentId: AGENT_ID,
								fileId: csvId,
							}),
						),
						mediaType: 'text/csv',
						filename: 'data.csv',
					},
					{
						type: 'file',
						data: new URL(
							buildAgentFileUrl({
								origin: ORIGIN,
								orgId: ORG_ID,
								agentId: AGENT_ID,
								fileId: bigId,
							}),
						),
						mediaType: 'text/plain',
						filename: 'huge.log',
					},
				],
			},
		]
		const resolved = await resolveModelMessageAttachments({
			messages,
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: true,
			readFile: async (id) => store.get(id) ?? null,
		})
		const parts = (resolved.messages[0] as Extract<ModelMessage, { role: 'user' }>).content
		if (!Array.isArray(parts)) throw new Error('expected array parts')
		expect(parts[0]).toEqual({
			type: 'text',
			text: `<attached_file name="data.csv" media_type="text/csv" bytes="${CSV_BYTES.byteLength}" workspace_path="/workspace/uploads/${csvId}/data.csv">\nid,name\n1,Hare\n\n</attached_file>`,
		})
		expect(parts[1]?.type).toBe('text')
		if (parts[1]?.type === 'text') {
			expect(parts[1].text).toContain('truncated 500 characters')
			expect(parts[1].text).toContain(`/workspace/uploads/${bigId}/huge.log`)
		}
	})

	it('never cuts an inlined text attachment through a surrogate pair', async () => {
		const id = 'file_77777777-7777-7777-7777-777777777777'
		// The emoji straddles the cut: its high surrogate is the last unit the limit would keep.
		const text = `${'a'.repeat(MAX_INLINE_TEXT_CHARS - 1)}😀${'b'.repeat(10)}`
		const bytes = new TextEncoder().encode(text)
		const resolved = await resolveModelMessageAttachments({
			messages: [
				{
					role: 'user',
					content: [
						{
							type: 'file',
							data: new URL(
								buildAgentFileUrl({ origin: ORIGIN, orgId: ORG_ID, agentId: AGENT_ID, fileId: id }),
							),
							mediaType: 'text/plain',
							filename: 'emoji.log',
						},
					],
				},
			],
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: false,
			readFile: async () =>
				makeStored({ id, filename: 'emoji.log', mediaType: 'text/plain', bytes }),
		})
		const parts = (resolved.messages[0] as Extract<ModelMessage, { role: 'user' }>).content
		if (!Array.isArray(parts)) throw new Error('expected array parts')
		const part = parts[0]
		if (part?.type !== 'text') throw new Error('expected a text part')
		// A lone surrogate would reach the provider as invalid text in the request body.
		expect(part.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
		expect(part.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
		expect(part.text).not.toContain('😀')
		expect(part.text).toContain(
			`<attached_file name="emoji.log" media_type="text/plain" bytes="${bytes.byteLength}">\n${'a'.repeat(MAX_INLINE_TEXT_CHARS - 1)}\n[... truncated; showing first ${MAX_INLINE_TEXT_CHARS - 1} of ${text.length} characters.]\n</attached_file>`,
		)
	})

	it('blocks cross-agent URLs, omits external URLs (SSRF), decodes data URLs, and handles deleted files', async () => {
		const foreignId = 'file_55555555-5555-5555-5555-555555555555'
		const missingId = 'file_66666666-6666-6666-6666-666666666666'
		const messages: ModelMessage[] = [
			{
				role: 'user',
				content: [
					{
						type: 'file',
						data: new URL(
							buildAgentFileUrl({
								origin: ORIGIN,
								orgId: 'other-org',
								agentId: AGENT_ID,
								fileId: foreignId,
							}),
						),
						mediaType: 'text/plain',
						filename: 'secret.txt',
					},
					{
						type: 'file',
						data: new URL(
							buildAgentFileUrl({
								origin: ORIGIN,
								orgId: ORG_ID,
								agentId: AGENT_ID,
								fileId: missingId,
							}),
						),
						mediaType: 'text/plain',
						filename: 'gone.txt',
					},
					{
						type: 'file',
						data: new URL('http://169.254.169.254/latest/meta-data/'),
						mediaType: 'text/plain',
						filename: 'ssrf.txt',
					},
					{
						type: 'file',
						data: new URL(
							`data:application/json;base64,${bytesToBase64(new TextEncoder().encode('{"ok":true}'))}`,
						),
						mediaType: 'application/json',
						filename: 'inline.json',
					},
				],
			},
		]
		const resolved = await resolveModelMessageAttachments({
			messages,
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: false,
			readFile: async () => null,
		})
		const parts = (resolved.messages[0] as Extract<ModelMessage, { role: 'user' }>).content
		if (!Array.isArray(parts)) throw new Error('expected array parts')
		expect(parts).toEqual([
			{
				type: 'text',
				text: '[Attached file "secret.txt" belongs to another agent and was omitted.]',
			},
			{ type: 'text', text: '[Attached file "gone.txt" is no longer available.]' },
			{
				type: 'text',
				text: '[External attachment URL for "ssrf.txt" was omitted for security. Upload the file directly to attach it.]',
			},
			{
				type: 'text',
				text: '<attached_file name="inline.json" media_type="application/json" bytes="11">\n{"ok":true}\n</attached_file>',
			},
		])
	})

	it('resolves attachments across messages and parts concurrently while preserving order', async () => {
		const idA = 'file_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
		const idB = 'file_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
		const idC = 'file_cccccccc-cccc-cccc-cccc-cccccccccccc'
		let inFlight = 0
		let maxInFlight = 0
		let resolveRelease!: () => void
		const releasePromise = new Promise<void>((resolve) => {
			resolveRelease = resolve
		})

		const resolved = await resolveModelMessageAttachments({
			messages: [
				{
					role: 'user',
					content: [
						{
							type: 'file',
							data: new URL(
								buildAgentFileUrl({
									origin: ORIGIN,
									orgId: ORG_ID,
									agentId: AGENT_ID,
									fileId: idA,
								}),
							),
							mediaType: 'text/plain',
							filename: 'a.txt',
						},
						{
							type: 'file',
							data: new URL(
								buildAgentFileUrl({
									origin: ORIGIN,
									orgId: ORG_ID,
									agentId: AGENT_ID,
									fileId: idB,
								}),
							),
							mediaType: 'text/plain',
							filename: 'b.txt',
						},
					],
				},
				{
					role: 'user',
					content: [
						{
							type: 'file',
							data: new URL(
								buildAgentFileUrl({
									origin: ORIGIN,
									orgId: ORG_ID,
									agentId: AGENT_ID,
									fileId: idC,
								}),
							),
							mediaType: 'text/plain',
							filename: 'c.txt',
						},
					],
				},
			],
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: false,
			readFile: async (id) => {
				inFlight += 1
				maxInFlight = Math.max(maxInFlight, inFlight)
				if (inFlight === 3) resolveRelease()
				await releasePromise
				inFlight -= 1
				return makeStored({
					id,
					filename: `${id}.txt`,
					mediaType: 'text/plain',
					bytes: new TextEncoder().encode(id),
				})
			},
		})

		expect(maxInFlight).toBe(3)
		expect(resolved.changed).toBe(true)
		const m0 = (resolved.messages[0] as Extract<ModelMessage, { role: 'user' }>).content
		const m1 = (resolved.messages[1] as Extract<ModelMessage, { role: 'user' }>).content
		expect(Array.isArray(m0) && m0[0]?.type === 'text' && m0[0].text).toContain(idA)
		expect(Array.isArray(m0) && m0[1]?.type === 'text' && m0[1].text).toContain(idB)
		expect(Array.isArray(m1) && m1[0]?.type === 'text' && m1[0].text).toContain(idC)
	})

	it('deduplicates repeated references to the same stored file ID within a turn', async () => {
		const sharedId = 'file_dddddddd-dddd-dddd-dddd-dddddddddddd'
		let reads = 0
		const sharedUrl = new URL(
			buildAgentFileUrl({ origin: ORIGIN, orgId: ORG_ID, agentId: AGENT_ID, fileId: sharedId }),
		)
		const resolved = await resolveModelMessageAttachments({
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'file', data: sharedUrl, mediaType: 'text/plain', filename: 'notes.txt' },
					],
				},
				{
					role: 'user',
					content: [
						{ type: 'file', data: sharedUrl, mediaType: 'text/plain', filename: 'notes.txt' },
					],
				},
			],
			orgId: ORG_ID,
			agentId: AGENT_ID,
			workspaceEnabled: false,
			readFile: async (id) => {
				reads += 1
				return makeStored({
					id,
					filename: 'notes.txt',
					mediaType: 'text/plain',
					bytes: new TextEncoder().encode('hello once'),
				})
			},
		})
		expect(reads).toBe(1)
		expect(resolved.changed).toBe(true)
		const m0 = (resolved.messages[0] as Extract<ModelMessage, { role: 'user' }>).content
		const m1 = (resolved.messages[1] as Extract<ModelMessage, { role: 'user' }>).content
		expect(Array.isArray(m0) && m0[0]?.type === 'text' && m0[0].text).toContain('hello once')
		expect(Array.isArray(m1) && m1[0]?.type === 'text' && m1[0].text).toContain('hello once')
	})
})
