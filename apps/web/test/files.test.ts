import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { agents } from '@hare/data/schema'
import { bytesToBase64 } from '@hare/kit'
import type { UIMessage } from 'ai'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { requireMember } from '../src/lib/auth-guards'
import {
	attachmentDisplayKind,
	estimateContextTokens,
	groupMessageParts,
} from '../src/lib/chat-view'
import {
	deleteAgentFile,
	fileDownloadUrl,
	listAgentFiles,
	sortAgentFilesNewestFirst,
	totalAgentFilesBytes,
	uploadChatFile,
	uploadFilePart,
} from '../src/lib/files'
import { auth, signUp } from './helpers'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('web chat file helpers', () => {
	it('classifies attachment display kinds and builds download URLs', () => {
		expect(attachmentDisplayKind('image/png', 'shot.png')).toBe('image')
		expect(attachmentDisplayKind('audio/mpeg', 'clip.mp3')).toBe('audio')
		expect(attachmentDisplayKind('application/pdf', 'spec.pdf')).toBe('pdf')
		expect(attachmentDisplayKind('text/csv', 'rows.csv')).toBe('spreadsheet')
		expect(attachmentDisplayKind('application/json', 'data.json')).toBe('code')
		expect(attachmentDisplayKind('text/markdown', 'notes.md')).toBe('document')
		expect(attachmentDisplayKind('application/octet-stream', 'blob.bin')).toBe('file')

		const hareUrl =
			'https://hare.test/api/v1/orgs/org-1/agents/agent-1/files/file_11111111-1111-1111-1111-111111111111'
		expect(fileDownloadUrl(hareUrl)).toBe(`${hareUrl}?download=1`)
		const relativeHareUrl =
			'/api/v1/orgs/org-1/agents/agent-1/files/file_11111111-1111-1111-1111-111111111111'
		expect(fileDownloadUrl(relativeHareUrl)).toBe(`${relativeHareUrl}?download=1`)
		expect(fileDownloadUrl(`${relativeHareUrl}?foo=bar`)).toBe(
			`${relativeHareUrl}?foo=bar&download=1`,
		)
		expect(fileDownloadUrl('data:text/plain;base64,aGk=')).toBe('data:text/plain;base64,aGk=')
	})

	it('groups consecutive file parts and estimates tokens safely for file messages', () => {
		const message: UIMessage = {
			id: 'm1',
			role: 'user',
			parts: [
				{
					type: 'file',
					url: 'https://hare.test/api/v1/orgs/o/agents/a/files/file_11111111-1111-1111-1111-111111111111',
					mediaType: 'image/png',
					filename: 'a.png',
				},
				{
					type: 'file',
					url: 'https://hare.test/api/v1/orgs/o/agents/a/files/file_22222222-2222-2222-2222-222222222222',
					mediaType: 'application/pdf',
					filename: 'b.pdf',
				},
				{ type: 'text', text: 'Compare these two.' },
			],
		}
		const blocks = groupMessageParts(message)
		expect(blocks).toHaveLength(2)
		expect(blocks[0]?.kind).toBe('files')
		if (blocks[0]?.kind === 'files') {
			expect(blocks[0].entries).toHaveLength(2)
		}
		expect(blocks[1]?.kind).toBe('part')
		expect(estimateContextTokens([message])).toBeGreaterThan(500)
	})

	it('validates files client-side and uploads via multipart FormData', async () => {
		const fetcher = vi.fn<typeof fetch>()
		await expect(
			uploadChatFile({
				orgId: 'org-1',
				agentId: 'agent-1',
				file: new File([new Uint8Array(0)], 'empty.txt', { type: 'text/plain' }),
				fetcher,
			}),
		).rejects.toThrow('"empty.txt" is empty.')
		expect(fetcher).not.toHaveBeenCalled()

		await expect(
			uploadChatFile({
				orgId: 'org-1',
				agentId: 'agent-1',
				file: new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' }),
				fetcher,
			}),
		).rejects.toThrow('Unsupported file type')
		expect(fetcher).not.toHaveBeenCalled()

		const uploadedMeta = {
			id: 'file_11111111-1111-1111-1111-111111111111',
			filename: 'notes.md',
			mediaType: 'text/markdown',
			size: 5,
			url: 'https://hare.test/api/v1/orgs/org-1/agents/agent-1/files/file_11111111-1111-1111-1111-111111111111',
			workspacePath: '/workspace/uploads/file_11111111-1111-1111-1111-111111111111/notes.md',
			createdAt: '2026-12-27T00:00:00.000Z',
		}
		fetcher.mockResolvedValueOnce(Response.json(uploadedMeta))
		const res = await uploadChatFile({
			orgId: 'org-1',
			agentId: 'agent-1',
			file: new File(['hello'], 'notes.md', { type: '' }),
			fetcher,
		})
		expect(res).toEqual(uploadedMeta)
		expect(fetcher).toHaveBeenCalledWith(
			'/api/v1/orgs/org-1/agents/agent-1/files',
			expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
		)

		// Already-uploaded Hare file URLs pass through uploadFilePart without re-uploading.
		const passthrough = await uploadFilePart({
			orgId: 'org-1',
			agentId: 'agent-1',
			part: {
				type: 'file',
				url: uploadedMeta.url,
				mediaType: uploadedMeta.mediaType,
				filename: uploadedMeta.filename,
			},
			fetcher,
		})
		expect(passthrough.url).toBe(uploadedMeta.url)
		expect(fetcher).toHaveBeenCalledTimes(1)
	})

	it('lists, sorts, totals, and deletes uploaded agent files with error propagation', async () => {
		const older = {
			id: 'file_11111111-1111-1111-1111-111111111111',
			filename: 'older.txt',
			mediaType: 'text/plain',
			size: 120,
			url: 'https://hare.test/api/v1/orgs/org-1/agents/agent-1/files/file_11111111-1111-1111-1111-111111111111',
			workspacePath: '/workspace/uploads/file_11111111-1111-1111-1111-111111111111/older.txt',
			createdAt: '2026-12-26T10:00:00.000Z',
		}
		const newer = {
			id: 'file_22222222-2222-2222-2222-222222222222',
			filename: 'newer.pdf',
			mediaType: 'application/pdf',
			size: 2048,
			url: 'https://hare.test/api/v1/orgs/org-1/agents/agent-1/files/file_22222222-2222-2222-2222-222222222222',
			workspacePath: '/workspace/uploads/file_22222222-2222-2222-2222-222222222222/newer.pdf',
			createdAt: '2026-12-28T12:00:00.000Z',
		}

		const fetcher = vi.fn<typeof fetch>()
		fetcher.mockResolvedValueOnce(Response.json({ files: [older, newer] }))
		const listed = await listAgentFiles({ orgId: 'org-1', agentId: 'agent-1', fetcher })
		expect(listed).toEqual([older, newer])
		expect(sortAgentFilesNewestFirst(listed).map((f) => f.id)).toEqual([newer.id, older.id])
		expect(totalAgentFilesBytes(listed)).toBe(2168)

		fetcher.mockResolvedValueOnce(Response.json({ deleted: true, id: older.id }))
		const deleted = await deleteAgentFile({
			orgId: 'org-1',
			agentId: 'agent-1',
			fileId: older.id,
			fetcher,
		})
		expect(deleted).toEqual({ deleted: true, id: older.id })
		expect(fetcher).toHaveBeenLastCalledWith(
			`/api/v1/orgs/org-1/agents/agent-1/files/${older.id}`,
			expect.objectContaining({ method: 'DELETE', credentials: 'same-origin' }),
		)

		fetcher.mockResolvedValueOnce(Response.json({ message: 'Agent is paused.' }, { status: 403 }))
		await expect(
			deleteAgentFile({ orgId: 'org-1', agentId: 'agent-1', fileId: newer.id, fetcher }),
		).rejects.toThrow('Agent is paused.')
	})
})

describe('hare-web /api/v1 file upload/download route via HARE_AGENTS binding', () => {
	it('enforces cookie CSRF origin checks and streams binary downloads from the binding', async () => {
		const owner = await signUp('web-files-owner@example.com')
		const { organizationId } = await requireMember({ auth, headers: owner.headers })
		const agentId = `agent_${crypto.randomUUID().slice(0, 8)}`
		await db.insert(agents).values({
			id: agentId,
			organizationId,
			name: 'Web Files Agent',
			templateId: 'assistant',
		})

		const uploadedId = 'file_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
		const binding = env.HARE_AGENTS as unknown as Record<string, unknown>
		const savedUpload = binding.uploadAgentFile
		const savedDownload = binding.downloadAgentFile
		binding.uploadAgentFile = vi.fn().mockResolvedValue({
			ok: true,
			result: {
				id: uploadedId,
				filename: 'shot.png',
				mediaType: 'image/png',
				size: PNG_BYTES.byteLength,
				url: `${BASE}/api/v1/orgs/${organizationId}/agents/${agentId}/files/${uploadedId}`,
				workspacePath: `/workspace/uploads/${uploadedId}/shot.png`,
				createdAt: '2026-12-27T00:00:00.000Z',
			},
		})
		binding.downloadAgentFile = vi.fn().mockResolvedValue({
			ok: true,
			result: {
				meta: {
					id: uploadedId,
					filename: 'shot.png',
					mediaType: 'image/png',
					size: PNG_BYTES.byteLength,
					url: `${BASE}/api/v1/orgs/${organizationId}/agents/${agentId}/files/${uploadedId}`,
					workspacePath: `/workspace/uploads/${uploadedId}/shot.png`,
					createdAt: '2026-12-27T00:00:00.000Z',
				},
				bytes: PNG_BYTES,
			},
		})

		try {
			const cookie = owner.headers.get('cookie') ?? ''
			// Cookie POST without Origin is refused (CSRF).
			const noOrigin = await exports.default.fetch(
				`${BASE}/api/v1/orgs/${organizationId}/agents/${agentId}/files`,
				{
					method: 'POST',
					headers: { cookie, 'content-type': 'application/json' },
					body: JSON.stringify({
						filename: 'shot.png',
						mediaType: 'image/png',
						contentBase64: bytesToBase64(PNG_BYTES),
					}),
				},
			)
			expect(noOrigin.status).toBe(403)

			// Cookie POST with matching Origin succeeds.
			const form = new FormData()
			form.append('file', new File([PNG_BYTES], 'shot.png', { type: 'image/png' }))
			const okUpload = await exports.default.fetch(
				`${BASE}/api/v1/orgs/${organizationId}/agents/${agentId}/files`,
				{
					method: 'POST',
					headers: { cookie, origin: BASE },
					body: form,
				},
			)
			expect(okUpload.status).toBe(200)
			const meta = (await okUpload.json()) as { id: string; url: string }
			expect(meta.id).toBe(uploadedId)

			// Cookie GET downloads raw bytes with safe headers.
			const okDownload = await exports.default.fetch(meta.url, { headers: { cookie } })
			expect(okDownload.status).toBe(200)
			expect(okDownload.headers.get('content-type')).toBe('image/png')
			expect(okDownload.headers.get('x-content-type-options')).toBe('nosniff')
			expect(new Uint8Array(await okDownload.arrayBuffer())).toEqual(PNG_BYTES)
		} finally {
			if (savedUpload === undefined) delete binding.uploadAgentFile
			else binding.uploadAgentFile = savedUpload
			if (savedDownload === undefined) delete binding.downloadAgentFile
			else binding.downloadAgentFile = savedDownload
		}
	})
})
