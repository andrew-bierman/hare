// Internal Workers RPC handlers for chat file attachments (unreachable over HTTP).
// Files live in the calling member's own `HareChat` Durable Object workspace (`/workspace/uploads/...`),
// with metadata indexed in the DO's SQLite `hare_files` table.
import { createDb, isAgentMember, loadAgentAccess } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import {
	buildAgentFileUrl,
	isValidAttachmentId,
	MAX_ATTACHMENT_BYTES,
	resolveAttachmentMediaType,
	sanitizeAttachmentFilename,
	validateAttachmentBytes,
} from '@hare/kit'
import { getAgentByName } from 'agents'
import { z } from 'zod'

export type AgentFileRpcErrorStatus = 'BAD_REQUEST' | 'FORBIDDEN' | 'NOT_FOUND'

export interface AgentFileRpcMeta {
	id: string
	filename: string
	mediaType: string
	size: number
	url: string
	workspacePath: string
	createdAt: string
}

export type UploadAgentFileRpcInput = {
	orgId: string
	agentId: string
	userId: string
	filename: string
	mediaType: string
	bytes: Uint8Array
	origin: string
}

export type DownloadAgentFileRpcInput = {
	orgId: string
	agentId: string
	userId: string
	fileId: string
}

export type ListAgentFilesRpcInput = {
	orgId: string
	agentId: string
	userId: string
	origin: string
}

export type DeleteAgentFileRpcInput = {
	orgId: string
	agentId: string
	userId: string
	fileId: string
}

export type UploadAgentFileRpcResponse =
	| { ok: true; result: AgentFileRpcMeta }
	| { ok: false; status: AgentFileRpcErrorStatus; message: string }

export type DownloadAgentFileRpcResponse =
	| { ok: true; result: { meta: AgentFileRpcMeta; bytes: Uint8Array } | null }
	| { ok: false; status: AgentFileRpcErrorStatus; message: string }

export type ListAgentFilesRpcResponse =
	| { ok: true; result: { files: AgentFileRpcMeta[] } }
	| { ok: false; status: AgentFileRpcErrorStatus; message: string }

export type DeleteAgentFileRpcResponse =
	| { ok: true; result: { deleted: boolean; id: string } }
	| { ok: false; status: AgentFileRpcErrorStatus; message: string }

const OwnerSchema = z.object({
	orgId: z.string().min(1),
	agentId: z.string().min(1),
	userId: z.string().min(1),
})

async function resolveOwnerStub(
	raw: { orgId: string; agentId: string; userId: string },
	env: Env,
	options: { writable: boolean },
) {
	const parsed = OwnerSchema.safeParse(raw)
	if (!parsed.success) {
		return {
			ok: false as const,
			status: 'BAD_REQUEST' as const,
			message: parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid request.',
		}
	}
	const { orgId, agentId, userId } = parsed.data
	const db = createDb(env.DB)
	const [agent, belongs] = await Promise.all([
		loadAgentAccess(db, { agentId, organizationId: orgId, checkBlocked: options.writable }),
		isAgentMember(db, { agentId, userId }),
	])
	if (!agent || !belongs) {
		return { ok: false as const, status: 'NOT_FOUND' as const, message: 'Agent not found.' }
	}
	if (options.writable && agent.blocked) {
		return { ok: false as const, status: 'FORBIDDEN' as const, message: agent.blocked.message }
	}
	const stub = await getAgentByName(env.HareChat, connectInstanceName(agentId, userId))
	return { ok: true as const, owner: { orgId, agentId, userId }, stub }
}

export async function uploadAgentFileRpc(
	input: UploadAgentFileRpcInput,
	env: Env,
): Promise<UploadAgentFileRpcResponse> {
	const target = await resolveOwnerStub(input, env, { writable: true })
	if (!target.ok) return target

	const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes)
	if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
		return { ok: false, status: 'BAD_REQUEST', message: 'File exceeds the 10 MB limit.' }
	}
	const mediaType = resolveAttachmentMediaType({
		filename: input.filename,
		declaredMediaType: input.mediaType,
	})
	if (!mediaType) {
		return {
			ok: false,
			status: 'BAD_REQUEST',
			message: `Unsupported file type (${input.mediaType || input.filename || 'unknown'}).`,
		}
	}
	const check = validateAttachmentBytes({ bytes, mediaType })
	if (!check.ok) {
		return { ok: false, status: 'BAD_REQUEST', message: check.message }
	}
	const safeFilename = sanitizeAttachmentFilename(input.filename, mediaType)
	const stored = await target.stub.storeAttachment({
		...target.owner,
		filename: safeFilename,
		mediaType,
		bytes,
	})
	if (!stored.ok) {
		return { ok: false, status: 'BAD_REQUEST', message: stored.message }
	}
	const { file } = stored
	return {
		ok: true,
		result: {
			...file,
			url: buildAgentFileUrl({
				origin: input.origin,
				orgId: target.owner.orgId,
				agentId: target.owner.agentId,
				fileId: file.id,
			}),
		},
	}
}

export async function downloadAgentFileRpc(
	input: DownloadAgentFileRpcInput,
	env: Env,
): Promise<DownloadAgentFileRpcResponse> {
	if (!isValidAttachmentId(input.fileId)) {
		return { ok: true, result: null }
	}
	const target = await resolveOwnerStub(input, env, { writable: false })
	if (!target.ok) return target

	const found = await target.stub.readAttachment({
		...target.owner,
		fileId: input.fileId,
	})
	if (!found) return { ok: true, result: null }
	return {
		ok: true,
		result: {
			meta: {
				...found.meta,
				url: buildAgentFileUrl({
					origin: env.HARE_WEB_ORIGIN || 'https://hare.local',
					orgId: target.owner.orgId,
					agentId: target.owner.agentId,
					fileId: found.meta.id,
				}),
			},
			bytes: found.bytes,
		},
	}
}

export async function listAgentFilesRpc(
	input: ListAgentFilesRpcInput,
	env: Env,
): Promise<ListAgentFilesRpcResponse> {
	const target = await resolveOwnerStub(input, env, { writable: false })
	if (!target.ok) return target

	const rows = await target.stub.listAttachments(target.owner)
	return {
		ok: true,
		result: {
			files: rows.map((row) => ({
				...row,
				url: buildAgentFileUrl({
					origin: input.origin,
					orgId: target.owner.orgId,
					agentId: target.owner.agentId,
					fileId: row.id,
				}),
			})),
		},
	}
}

export async function deleteAgentFileRpc(
	input: DeleteAgentFileRpcInput,
	env: Env,
): Promise<DeleteAgentFileRpcResponse> {
	if (!isValidAttachmentId(input.fileId)) {
		return { ok: true, result: { deleted: false, id: input.fileId } }
	}
	const target = await resolveOwnerStub(input, env, { writable: false })
	if (!target.ok) return target

	const result = await target.stub.deleteAttachment({
		...target.owner,
		fileId: input.fileId,
	})
	return { ok: true, result }
}
