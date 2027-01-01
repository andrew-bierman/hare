import { buildAgentFileUrl, MAX_ATTACHMENT_BYTES } from '@hare/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
	deleteAgentFileRpc,
	downloadAgentFileRpc,
	listAgentFilesRpc,
	uploadAgentFileRpc,
} from '../src/files'

const { createDbMock, loadAgentAccessMock, isAgentMemberMock, getAgentByNameMock } = vi.hoisted(
	() => ({
		createDbMock: vi.fn(() => ({})),
		loadAgentAccessMock: vi.fn(),
		isAgentMemberMock: vi.fn(async () => true),
		getAgentByNameMock: vi.fn(),
	}),
)

vi.mock('@hare/data', () => ({
	createDb: createDbMock,
	loadAgentAccess: loadAgentAccessMock,
	isAgentMember: isAgentMemberMock,
}))

vi.mock('agents', () => ({
	getAgentByName: getAgentByNameMock,
}))

function makeStub() {
	return {
		storeAttachment: vi.fn(),
		readAttachment: vi.fn(),
		listAttachments: vi.fn(),
		deleteAttachment: vi.fn(),
	}
}

const VALID_OWNER = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }
const VALID_FILE_ID = 'file_0123456789abcdef0123456789abcdef'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])

const ACTIVE_AGENT = {
	agentId: 'agent_1',
	organizationId: 'org_1',
	activeVersionId: 'ver_1',
	blocked: null,
}

describe('files RPC', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('refuses someone who is no longer a member', async () => {
		const env = { DB: {}, HareChat: {}, HARE_WEB_ORIGIN: 'https://hare.example' } as unknown as Env
		loadAgentAccessMock.mockResolvedValueOnce(ACTIVE_AGENT)
		isAgentMemberMock.mockResolvedValueOnce(false)
		expect(
			await listAgentFilesRpc({ ...VALID_OWNER, origin: 'https://hare.example' }, env),
		).toMatchObject({ ok: false, status: 'NOT_FOUND' })
		expect(getAgentByNameMock).not.toHaveBeenCalled()
	})

	it('rejects empty owner identifiers with BAD_REQUEST without touching DB or DO', async () => {
		const env = { DB: {}, HareChat: {}, HARE_WEB_ORIGIN: 'https://hare.example' } as unknown as Env
		const res = await listAgentFilesRpc(
			{ orgId: '', agentId: 'agent_1', userId: 'user_1', origin: 'https://hare.example' },
			env,
		)
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.status).toBe('BAD_REQUEST')
		expect(loadAgentAccessMock).not.toHaveBeenCalled()
		expect(getAgentByNameMock).not.toHaveBeenCalled()
	})

	it('refuses unknown or cross-org agents with NOT_FOUND and blocked uploads with FORBIDDEN', async () => {
		const env = { DB: {}, HareChat: {}, HARE_WEB_ORIGIN: 'https://hare.example' } as unknown as Env

		loadAgentAccessMock.mockResolvedValueOnce(null)
		expect(
			await listAgentFilesRpc({ ...VALID_OWNER, origin: 'https://hare.example' }, env),
		).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})
		expect(loadAgentAccessMock).toHaveBeenLastCalledWith(expect.anything(), {
			agentId: 'agent_1',
			organizationId: 'org_1',
			checkBlocked: false,
		})

		loadAgentAccessMock.mockResolvedValueOnce({
			...ACTIVE_AGENT,
			blocked: { code: 'agent_suspended', message: 'This agent is paused.' },
		})
		expect(
			await uploadAgentFileRpc(
				{
					...VALID_OWNER,
					filename: 'note.txt',
					mediaType: 'text/plain',
					bytes: new TextEncoder().encode('hello'),
					origin: 'https://hare.example',
				},
				env,
			),
		).toEqual({
			ok: false,
			status: 'FORBIDDEN',
			message: 'This agent is paused.',
		})
		expect(loadAgentAccessMock).toHaveBeenLastCalledWith(expect.anything(), {
			agentId: 'agent_1',
			organizationId: 'org_1',
			checkBlocked: true,
		})
		expect(getAgentByNameMock).not.toHaveBeenCalled()
	})

	it('validates size limit, media type, and magic bytes before storing attachments', async () => {
		const stub = makeStub()
		getAgentByNameMock.mockResolvedValue(stub)
		loadAgentAccessMock.mockResolvedValue(ACTIVE_AGENT)
		const env = { DB: {}, HareChat: {}, HARE_WEB_ORIGIN: 'https://hare.example' } as unknown as Env

		const oversized = await uploadAgentFileRpc(
			{
				...VALID_OWNER,
				filename: 'big.txt',
				mediaType: 'text/plain',
				bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
				origin: 'https://hare.example',
			},
			env,
		)
		expect(oversized).toEqual({
			ok: false,
			status: 'BAD_REQUEST',
			message: 'File exceeds the 10 MB limit.',
		})

		const unsupported = await uploadAgentFileRpc(
			{
				...VALID_OWNER,
				filename: 'malware.exe',
				mediaType: 'application/x-msdownload',
				bytes: new Uint8Array([0x4d, 0x5a]),
				origin: 'https://hare.example',
			},
			env,
		)
		expect(unsupported.ok).toBe(false)
		if (!unsupported.ok) expect(unsupported.status).toBe('BAD_REQUEST')

		const spoofedPng = await uploadAgentFileRpc(
			{
				...VALID_OWNER,
				filename: 'fake.png',
				mediaType: 'image/png',
				bytes: new TextEncoder().encode('not actually a png'),
				origin: 'https://hare.example',
			},
			env,
		)
		expect(spoofedPng.ok).toBe(false)
		if (!spoofedPng.ok) expect(spoofedPng.status).toBe('BAD_REQUEST')
		expect(stub.storeAttachment).not.toHaveBeenCalled()
	})

	it('stores, lists, downloads, and deletes valid attachments and short-circuits invalid IDs', async () => {
		const stub = makeStub()
		getAgentByNameMock.mockResolvedValue(stub)
		loadAgentAccessMock.mockResolvedValue(ACTIVE_AGENT)
		const env = { DB: {}, HareChat: {}, HARE_WEB_ORIGIN: 'https://hare.example' } as unknown as Env

		expect(await downloadAgentFileRpc({ ...VALID_OWNER, fileId: '../bad' }, env)).toEqual({
			ok: true,
			result: null,
		})
		expect(await deleteAgentFileRpc({ ...VALID_OWNER, fileId: '../bad' }, env)).toEqual({
			ok: true,
			result: { deleted: false, id: '../bad' },
		})
		expect(loadAgentAccessMock).not.toHaveBeenCalled()

		const meta = {
			id: VALID_FILE_ID,
			filename: 'shot.png',
			mediaType: 'image/png',
			size: PNG_BYTES.byteLength,
			workspacePath: `/workspace/uploads/${VALID_FILE_ID}-shot.png`,
			createdAt: '2026-12-29T00:00:00.000Z',
		}
		stub.storeAttachment.mockResolvedValueOnce({ ok: true, file: meta })
		const uploaded = await uploadAgentFileRpc(
			{
				...VALID_OWNER,
				filename: '../shot.png',
				mediaType: 'image/png',
				bytes: PNG_BYTES,
				origin: 'https://hare.example',
			},
			env,
		)
		const expectedUrl = buildAgentFileUrl({
			origin: 'https://hare.example',
			orgId: VALID_OWNER.orgId,
			agentId: VALID_OWNER.agentId,
			fileId: VALID_FILE_ID,
		})
		expect(uploaded).toEqual({
			ok: true,
			result: { ...meta, url: expectedUrl },
		})

		stub.listAttachments.mockResolvedValueOnce([meta])
		expect(
			await listAgentFilesRpc({ ...VALID_OWNER, origin: 'https://hare.example' }, env),
		).toEqual({
			ok: true,
			result: { files: [{ ...meta, url: expectedUrl }] },
		})

		stub.readAttachment.mockResolvedValueOnce({ meta, bytes: PNG_BYTES })
		expect(await downloadAgentFileRpc({ ...VALID_OWNER, fileId: VALID_FILE_ID }, env)).toEqual({
			ok: true,
			result: { meta: { ...meta, url: expectedUrl }, bytes: PNG_BYTES },
		})

		stub.deleteAttachment.mockResolvedValueOnce({ deleted: true, id: VALID_FILE_ID })
		expect(await deleteAgentFileRpc({ ...VALID_OWNER, fileId: VALID_FILE_ID }, env)).toEqual({
			ok: true,
			result: { deleted: true, id: VALID_FILE_ID },
		})
	})
})
