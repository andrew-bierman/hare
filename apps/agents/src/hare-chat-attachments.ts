import {
	isValidAttachmentId,
	MAX_ATTACHMENT_BYTES,
	MAX_THREAD_FILE_BYTES,
	sanitizeAttachmentFilename,
} from '@hare/kit'
import type { ResolvedStoredAttachment } from './attachments'

export type SqlExec = <T = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[]

export interface AttachmentWorkspaceFs {
	mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>
	writeFile(path: string, data: Uint8Array): Promise<unknown>
	readFile(path: string): Promise<Uint8Array | AsyncIterable<Uint8Array>>
	rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<unknown>
}

export interface StoredAttachmentMeta {
	id: string
	filename: string
	mediaType: string
	size: number
	workspacePath: string
	createdAt: string
}

/**
 * Durable Object SQLite + workspace-backed attachment store for a chat thread (`hare_files`).
 */
export class HareAttachmentStore {
	readonly #sql: SqlExec
	readonly #getFs: () => AttachmentWorkspaceFs
	#tableReady = false

	constructor(options: { sql: SqlExec; getFs: () => AttachmentWorkspaceFs }) {
		this.#sql = options.sql
		this.#getFs = options.getFs
	}

	#ensureTable() {
		if (this.#tableReady) return
		this.#sql`CREATE TABLE IF NOT EXISTS hare_files (
			id TEXT PRIMARY KEY,
			org_id TEXT NOT NULL,
			agent_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			filename TEXT NOT NULL,
			media_type TEXT NOT NULL,
			size_bytes INTEGER NOT NULL,
			workspace_path TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)`
		this.#sql`CREATE INDEX IF NOT EXISTS hare_files_owner_created_idx
			ON hare_files (org_id, agent_id, user_id, created_at DESC)`
		this.#tableReady = true
	}

	async #readWorkspaceBytes(path: string): Promise<Uint8Array | null> {
		try {
			const result = await this.#getFs().readFile(path)
			if (result instanceof Uint8Array) return result
			const chunks: Uint8Array[] = []
			let total = 0
			for await (const chunk of result) {
				chunks.push(chunk)
				total += chunk.byteLength
			}
			if (chunks.length === 1 && chunks[0]) return chunks[0]
			const merged = new Uint8Array(total)
			let offset = 0
			for (const chunk of chunks) {
				merged.set(chunk, offset)
				offset += chunk.byteLength
			}
			return merged
		} catch (error) {
			if (
				typeof error === 'object' &&
				error !== null &&
				'code' in error &&
				(error as { code?: unknown }).code === 'ENOENT'
			) {
				return null
			}
			throw error
		}
	}

	async readForTurn(options: {
		orgId: string
		agentId: string
		fileId: string
	}): Promise<ResolvedStoredAttachment | null> {
		if (!isValidAttachmentId(options.fileId)) return null
		this.#ensureTable()
		const [row] = this.#sql<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
		}>`SELECT id, filename, media_type AS mediaType, size_bytes AS size, workspace_path AS workspacePath
			FROM hare_files
			WHERE id = ${options.fileId} AND org_id = ${options.orgId} AND agent_id = ${options.agentId}
			LIMIT 1`
		if (!row) return null
		const bytes = await this.#readWorkspaceBytes(row.workspacePath)
		if (!bytes) return null
		return { ...row, bytes }
	}

	async store(input: {
		orgId: string
		agentId: string
		userId: string
		filename: string
		mediaType: string
		bytes: Uint8Array
	}): Promise<{ ok: true; file: StoredAttachmentMeta } | { ok: false; message: string }> {
		const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes)
		if (bytes.byteLength === 0) return { ok: false, message: 'File is empty.' }
		if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
			return { ok: false, message: 'File exceeds the 10 MB limit.' }
		}
		this.#ensureTable()
		const used =
			this.#sql<{ total: number }>`SELECT COALESCE(SUM(size_bytes), 0) AS total FROM hare_files`.at(
				0,
			)?.total ?? 0
		if (used + bytes.byteLength > MAX_THREAD_FILE_BYTES) {
			return {
				ok: false,
				message: 'This thread has reached its attachment storage limit. Delete older files first.',
			}
		}
		const id = `file_${crypto.randomUUID()}`
		const safeFilename = sanitizeAttachmentFilename(input.filename, input.mediaType)
		const dir = `/workspace/uploads/${id}`
		const workspacePath = `${dir}/${safeFilename}`
		const createdAtMs = Date.now()
		const fs = this.#getFs()
		await fs.mkdir(dir, { recursive: true })
		await fs.writeFile(workspacePath, bytes)
		this.#sql`INSERT INTO hare_files (
			id, org_id, agent_id, user_id, filename, media_type, size_bytes, workspace_path, created_at
		) VALUES (
			${id}, ${input.orgId}, ${input.agentId}, ${input.userId}, ${safeFilename},
			${input.mediaType}, ${bytes.byteLength}, ${workspacePath}, ${createdAtMs}
		)`
		return {
			ok: true,
			file: {
				id,
				filename: safeFilename,
				mediaType: input.mediaType,
				size: bytes.byteLength,
				workspacePath,
				createdAt: new Date(createdAtMs).toISOString(),
			},
		}
	}

	async read(input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}): Promise<{ meta: StoredAttachmentMeta; bytes: Uint8Array } | null> {
		if (!isValidAttachmentId(input.fileId)) return null
		this.#ensureTable()
		const [row] = this.#sql<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
			createdAt: number
		}>`SELECT id, filename, media_type AS mediaType, size_bytes AS size,
			workspace_path AS workspacePath, created_at AS createdAt
			FROM hare_files
			WHERE id = ${input.fileId}
				AND org_id = ${input.orgId}
				AND agent_id = ${input.agentId}
				AND user_id = ${input.userId}
			LIMIT 1`
		if (!row) return null
		const bytes = await this.#readWorkspaceBytes(row.workspacePath)
		if (!bytes) return null
		return {
			meta: {
				id: row.id,
				filename: row.filename,
				mediaType: row.mediaType,
				size: row.size,
				workspacePath: row.workspacePath,
				createdAt: new Date(row.createdAt).toISOString(),
			},
			bytes,
		}
	}

	list(input: { orgId: string; agentId: string; userId: string }): StoredAttachmentMeta[] {
		this.#ensureTable()
		return this.#sql<{
			id: string
			filename: string
			mediaType: string
			size: number
			workspacePath: string
			createdAt: number
		}>`SELECT id, filename, media_type AS mediaType, size_bytes AS size,
			workspace_path AS workspacePath, created_at AS createdAt
			FROM hare_files
			WHERE org_id = ${input.orgId} AND agent_id = ${input.agentId} AND user_id = ${input.userId}
			ORDER BY created_at DESC
			LIMIT 200`.map((row) => ({
			id: row.id,
			filename: row.filename,
			mediaType: row.mediaType,
			size: row.size,
			workspacePath: row.workspacePath,
			createdAt: new Date(row.createdAt).toISOString(),
		}))
	}

	async delete(input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}): Promise<{ deleted: boolean; id: string }> {
		if (!isValidAttachmentId(input.fileId)) return { deleted: false, id: input.fileId }
		this.#ensureTable()
		const [row] = this.#sql<{ id: string }>`SELECT id FROM hare_files
			WHERE id = ${input.fileId}
				AND org_id = ${input.orgId}
				AND agent_id = ${input.agentId}
				AND user_id = ${input.userId}
			LIMIT 1`
		if (!row) return { deleted: false, id: input.fileId }
		await this.#getFs()
			.rm(`/workspace/uploads/${input.fileId}`, { recursive: true, force: true })
			.catch(() => undefined)
		this.#sql`DELETE FROM hare_files WHERE id = ${input.fileId}`
		return { deleted: true, id: input.fileId }
	}
}
