// Agent chat attachment operations (`uploadAgentFile`, `listAgentFiles`, `deleteAgentFile`)
// plus shared byte upload/download helpers used by `/api/v1` multipart and binary routes.
import { REFUSALS } from '@hare/data/refusals'
import { agents, orgBilling } from '@hare/data/schema'
import {
	base64ToBytes,
	buildAgentFileUrl,
	isValidAttachmentId,
	MAX_ATTACHMENT_BYTES,
	resolveAttachmentMediaType,
	sanitizeAttachmentFilename,
	validateAttachmentBytes,
} from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
	type AgentFileMeta,
	defineOperation,
	type OperationContext,
	OperationError,
} from './operation'
import { AgentIdInput } from './schemas'

export const AgentFileMetaSchema = z.object({
	id: z.string(),
	filename: z.string(),
	mediaType: z.string(),
	size: z.number().int().nonnegative(),
	url: z.string(),
	workspacePath: z.string(),
	createdAt: z.string(),
})

export const UploadAgentFileBody = z.object({
	filename: z.string().min(1).max(255),
	mediaType: z.string().max(128).optional().default(''),
	contentBase64: z.string().min(1),
})

export const UploadAgentFileInput = UploadAgentFileBody.extend(AgentIdInput.shape)
export const UploadAgentFileOutput = AgentFileMetaSchema

export const ListAgentFilesInput = AgentIdInput
export const ListAgentFilesOutput = z.object({
	files: z.array(AgentFileMetaSchema),
})

export const DeleteAgentFileInput = AgentIdInput.extend({
	fileId: z.string().min(1),
})
export const DeleteAgentFileOutput = z.object({
	deleted: z.boolean(),
	id: z.string(),
})

async function loadFileAgent(
	ctx: OperationContext,
	agentId: string,
	options: { writable: boolean },
) {
	if (!ctx.org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	const orgId = ctx.org.id
	if (!options.writable) {
		const [agent] = await ctx.db
			.select({ id: agents.id })
			.from(agents)
			.where(and(eq(agents.id, agentId), eq(agents.organizationId, orgId)))
			.limit(1)
		if (!agent) {
			throw new OperationError('NOT_FOUND', 'Agent not found.')
		}
		return {
			owner: { orgId, agentId: agent.id, userId: ctx.principal.user.id },
		}
	}
	const [row] = await ctx.db
		.select({
			agentId: agents.id,
			agentStatus: agents.status,
			orgStatus: orgBilling.status,
		})
		.from(agents)
		.leftJoin(orgBilling, eq(orgBilling.organizationId, agents.organizationId))
		.where(and(eq(agents.id, agentId), eq(agents.organizationId, orgId)))
		.limit(1)
	if (!row) {
		throw new OperationError('NOT_FOUND', 'Agent not found.')
	}
	if (row.orgStatus === 'suspended') {
		throw new OperationError('FORBIDDEN', REFUSALS.org_suspended)
	}
	if (row.agentStatus === 'suspended') {
		throw new OperationError('FORBIDDEN', REFUSALS.agent_suspended)
	}
	return {
		owner: { orgId, agentId: row.agentId, userId: ctx.principal.user.id },
	}
}

function fileStore(ctx: OperationContext) {
	if (!ctx.files) {
		throw new OperationError('BAD_REQUEST', 'File storage is not configured.')
	}
	return ctx.files
}

let cachedOriginRaw: string | null = null
let cachedOriginResolved: string | null = null

function resolveOrigin(ctx: OperationContext, explicitOrigin?: string): string {
	const candidate = explicitOrigin?.trim() || ctx.webhookBaseUrl?.trim()
	if (candidate) {
		if (candidate === cachedOriginRaw && cachedOriginResolved !== null) {
			return cachedOriginResolved
		}
		try {
			const parsedOrigin = new URL(candidate).origin
			cachedOriginRaw = candidate
			cachedOriginResolved = parsedOrigin
			return parsedOrigin
		} catch {
			// Fall back to default origin below.
		}
	}
	return 'https://hare.local'
}

/** Validates and stores raw attachment bytes for the signed-in member's agent thread. */
export async function uploadAgentFileBytes(options: {
	ctx: OperationContext
	agentId: string
	filename: string
	declaredMediaType?: string | null
	bytes: Uint8Array
	origin?: string
}): Promise<AgentFileMeta> {
	const { ctx, agentId, filename, declaredMediaType, bytes, origin } = options
	if (!ctx.org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	const store = fileStore(ctx)
	const { owner } = await loadFileAgent(ctx, agentId, { writable: true })
	const mediaType = resolveAttachmentMediaType({ filename, declaredMediaType })
	if (!mediaType) {
		throw new OperationError(
			'BAD_REQUEST',
			`Unsupported file type (${declaredMediaType || filename || 'unknown'}). Upload images (PNG, JPEG, WebP, GIF), PDFs, audio, or text/code/JSON/CSV files.`,
		)
	}
	const check = validateAttachmentBytes({ bytes, mediaType })
	if (!check.ok) {
		throw new OperationError('BAD_REQUEST', check.message)
	}
	const safeFilename = sanitizeAttachmentFilename(filename, mediaType)
	const resolvedOrigin = resolveOrigin(ctx, origin)
	const stored = await store.upload({
		...owner,
		filename: safeFilename,
		mediaType,
		bytes,
		origin: resolvedOrigin,
	})
	return {
		...stored,
		url: buildAgentFileUrl({
			origin: resolvedOrigin,
			orgId: owner.orgId,
			agentId: owner.agentId,
			fileId: stored.id,
		}),
	}
}

/** Authorizes and reads raw attachment bytes for the signed-in member's agent thread. */
export async function downloadAgentFileBytes(options: {
	ctx: OperationContext
	agentId: string
	fileId: string
}): Promise<{ meta: AgentFileMeta; bytes: Uint8Array }> {
	const { ctx, agentId, fileId } = options
	if (!isValidAttachmentId(fileId)) {
		throw new OperationError('NOT_FOUND', 'File not found.')
	}
	const store = fileStore(ctx)
	const { owner } = await loadFileAgent(ctx, agentId, { writable: false })
	const found = await store.download({ ...owner, fileId })
	if (!found) {
		throw new OperationError('NOT_FOUND', 'File not found.')
	}
	return found
}

export const uploadAgentFileOp = defineOperation({
	name: 'uploadAgentFile',
	summary: "Upload a file attachment to the signed-in member's thread with an agent",
	permission: { kind: 'org' },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/files' },
	input: UploadAgentFileInput,
	output: UploadAgentFileOutput,
	run: async (ctx, input) => {
		fileStore(ctx)
		let bytes: Uint8Array
		try {
			bytes = base64ToBytes(input.contentBase64, MAX_ATTACHMENT_BYTES)
		} catch (error) {
			throw new OperationError(
				'BAD_REQUEST',
				error instanceof Error ? error.message : 'Invalid base64 file content.',
			)
		}
		return uploadAgentFileBytes({
			ctx,
			agentId: input.agentId,
			filename: input.filename,
			declaredMediaType: input.mediaType,
			bytes,
		})
	},
})

export const listAgentFilesOp = defineOperation({
	name: 'listAgentFiles',
	summary: "List files uploaded to the signed-in member's thread with an agent",
	permission: { kind: 'org' },
	mutates: false,
	http: { method: 'GET', path: '/orgs/:orgId/agents/:agentId/files' },
	input: ListAgentFilesInput,
	output: ListAgentFilesOutput,
	run: async (ctx, input) => {
		const store = fileStore(ctx)
		const { owner } = await loadFileAgent(ctx, input.agentId, { writable: false })
		const origin = resolveOrigin(ctx)
		const files = await store.list({ ...owner, origin })
		return {
			files: files.map((file) => ({
				...file,
				url: buildAgentFileUrl({
					origin,
					orgId: owner.orgId,
					agentId: owner.agentId,
					fileId: file.id,
				}),
			})),
		}
	},
})

export const deleteAgentFileOp = defineOperation({
	name: 'deleteAgentFile',
	summary: "Delete a file uploaded to the signed-in member's thread with an agent",
	permission: { kind: 'org' },
	mutates: true,
	http: { method: 'DELETE', path: '/orgs/:orgId/agents/:agentId/files/:fileId' },
	input: DeleteAgentFileInput,
	output: DeleteAgentFileOutput,
	run: async (ctx, input) => {
		if (!isValidAttachmentId(input.fileId)) {
			throw new OperationError('NOT_FOUND', 'File not found.')
		}
		const store = fileStore(ctx)
		const { owner } = await loadFileAgent(ctx, input.agentId, { writable: false })
		return store.delete({ ...owner, fileId: input.fileId })
	},
})
