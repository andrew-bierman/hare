// Data access helpers for per-agent MCP server header secrets (encrypted at rest; status never returns plaintext).
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './index'
import { agentMcpServerSecrets } from './schema'

function hasBatch(db: Db): boolean {
	return typeof (db as Partial<Pick<Db, 'batch'>>).batch === 'function'
}

/** Status metadata safe to return to callers: never includes ciphertext, IV, or plaintext. */
export interface McpServerSecretStatus {
	configured: boolean
	headerName: string | null
	updatedAt: Date | null
}

/** Encrypted header-secret row for runtime decryption; callers must never return it to clients. */
export interface McpServerSecretRecord {
	organizationId: string
	headerName: string
	ciphertext: string
	iv: string
	updatedAt: Date
}

/**
 * Inserts or replaces the encrypted header secret for `(agentId, serverName)`.
 * Returns the safe status metadata for the stored row.
 */
export async function setMcpServerSecret(
	db: Db,
	options: {
		agentId: string
		serverName: string
		organizationId: string
		headerName: string
		ciphertext: string
		iv: string
		now?: Date
	},
): Promise<McpServerSecretStatus> {
	const now = options.now ?? new Date()
	await db
		.insert(agentMcpServerSecrets)
		.values({
			agentId: options.agentId,
			serverName: options.serverName,
			organizationId: options.organizationId,
			headerName: options.headerName,
			ciphertext: options.ciphertext,
			iv: options.iv,
			createdAt: now,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: [agentMcpServerSecrets.agentId, agentMcpServerSecrets.serverName],
			set: {
				organizationId: options.organizationId,
				headerName: options.headerName,
				ciphertext: options.ciphertext,
				iv: options.iv,
				updatedAt: now,
			},
		})
	return { configured: true, headerName: options.headerName, updatedAt: now }
}

/** Returns safe status metadata for `(agentId, serverName)`, or a not-configured status when absent. */
export async function getMcpServerSecretStatus(
	db: Db,
	options: { agentId: string; serverName: string },
): Promise<McpServerSecretStatus> {
	const [row] = await db
		.select({
			headerName: agentMcpServerSecrets.headerName,
			updatedAt: agentMcpServerSecrets.updatedAt,
		})
		.from(agentMcpServerSecrets)
		.where(
			and(
				eq(agentMcpServerSecrets.agentId, options.agentId),
				eq(agentMcpServerSecrets.serverName, options.serverName),
			),
		)
		.limit(1)
	if (!row) return { configured: false, headerName: null, updatedAt: null }
	return { configured: true, headerName: row.headerName, updatedAt: row.updatedAt }
}

/**
 * Reads the encrypted header secret for `(agentId, serverName)` so the agent runtime can decrypt it.
 * Returns null when no secret is configured; callers must never expose the returned fields.
 */
export async function getMcpServerSecret(
	db: Db,
	options: { agentId: string; serverName: string },
): Promise<McpServerSecretRecord | null> {
	const [row] = await db
		.select({
			organizationId: agentMcpServerSecrets.organizationId,
			headerName: agentMcpServerSecrets.headerName,
			ciphertext: agentMcpServerSecrets.ciphertext,
			iv: agentMcpServerSecrets.iv,
			updatedAt: agentMcpServerSecrets.updatedAt,
		})
		.from(agentMcpServerSecrets)
		.where(
			and(
				eq(agentMcpServerSecrets.agentId, options.agentId),
				eq(agentMcpServerSecrets.serverName, options.serverName),
			),
		)
		.limit(1)
	return row ?? null
}

const SECRET_LOOKUP_CHUNK = 90

/**
 * Batch-reads encrypted header secrets for `(agentId, serverNames)` in minimal D1 round-trips,
 * keyed by `serverName`. Callers must never expose the returned fields.
 */
export async function getMcpServerSecrets(
	db: Db,
	options: { agentId: string; serverNames: readonly string[] },
): Promise<Map<string, McpServerSecretRecord>> {
	const byServer = new Map<string, McpServerSecretRecord>()
	if (options.serverNames.length === 0) return byServer
	const uniqueNames =
		options.serverNames.length === 1 ? [options.serverNames[0]!] : [...new Set(options.serverNames)]
	if (uniqueNames.length === 0) return byServer
	if (uniqueNames.length === 1) {
		const [onlyName] = uniqueNames
		const [row] = await db
			.select({
				serverName: agentMcpServerSecrets.serverName,
				organizationId: agentMcpServerSecrets.organizationId,
				headerName: agentMcpServerSecrets.headerName,
				ciphertext: agentMcpServerSecrets.ciphertext,
				iv: agentMcpServerSecrets.iv,
				updatedAt: agentMcpServerSecrets.updatedAt,
			})
			.from(agentMcpServerSecrets)
			.where(
				and(
					eq(agentMcpServerSecrets.agentId, options.agentId),
					eq(agentMcpServerSecrets.serverName, onlyName!),
				),
			)
			.limit(1)
		if (row) {
			const { serverName, ...record } = row
			byServer.set(serverName, record)
		}
		return byServer
	}
	const chunks: string[][] = []
	for (let i = 0; i < uniqueNames.length; i += SECRET_LOOKUP_CHUNK) {
		chunks.push(uniqueNames.slice(i, i + SECRET_LOOKUP_CHUNK))
	}
	const queries = chunks.map((chunk) =>
		db
			.select({
				serverName: agentMcpServerSecrets.serverName,
				organizationId: agentMcpServerSecrets.organizationId,
				headerName: agentMcpServerSecrets.headerName,
				ciphertext: agentMcpServerSecrets.ciphertext,
				iv: agentMcpServerSecrets.iv,
				updatedAt: agentMcpServerSecrets.updatedAt,
			})
			.from(agentMcpServerSecrets)
			.where(
				and(
					eq(agentMcpServerSecrets.agentId, options.agentId),
					inArray(agentMcpServerSecrets.serverName, chunk),
				),
			),
	)
	const results =
		queries.length > 1 && hasBatch(db)
			? await db.batch([queries[0]!, ...queries.slice(1)])
			: await Promise.all(queries)
	for (const rows of results) {
		for (const { serverName, ...record } of rows) {
			byServer.set(serverName, record)
		}
	}
	return byServer
}

/** Deletes the stored secret for `(agentId, serverName)`. Returns whether a row was removed. */
export async function clearMcpServerSecret(
	db: Db,
	options: { agentId: string; serverName: string; organizationId?: string },
): Promise<boolean> {
	const result = await db
		.delete(agentMcpServerSecrets)
		.where(
			and(
				eq(agentMcpServerSecrets.agentId, options.agentId),
				eq(agentMcpServerSecrets.serverName, options.serverName),
				options.organizationId !== undefined
					? eq(agentMcpServerSecrets.organizationId, options.organizationId)
					: undefined,
			),
		)
	return ((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0
}
