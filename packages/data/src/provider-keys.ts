// Provider keys (BYOK): storage only. Encryption/decryption live in @hare/kit
// (AES-256-GCM, AAD `{organizationId}:{provider}`); this module never sees plaintext.
import { and, eq } from 'drizzle-orm'
import type { Db } from './index'
import { providerKeys } from './schema'

export type ProviderKeyRow = typeof providerKeys.$inferSelect

export type ProviderKeyProvider = 'anthropic' | 'openai' | 'google'

/** Public view of a provider key: never includes ciphertext or iv. */
export interface ProviderKeyView {
	id: string
	organizationId: string
	provider: ProviderKeyProvider
	last4: string
	status: string
	createdAt: Date
	updatedAt: Date
}

function toView(row: ProviderKeyRow): ProviderKeyView {
	return {
		id: row.id,
		organizationId: row.organizationId,
		provider: row.provider,
		last4: row.last4,
		status: row.status,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	}
}

/** Lists an org's provider keys, masked. Org-scoped: callers pass the session org only. */
export async function listProviderKeys(db: Db, organizationId: string): Promise<ProviderKeyView[]> {
	const rows = await db
		.select()
		.from(providerKeys)
		.where(eq(providerKeys.organizationId, organizationId))
		.orderBy(providerKeys.provider)
	return rows.map(toView)
}

/** The stored (encrypted) key for one org/provider, or null. Internal: decrypt before use. */
export async function getProviderKey(
	db: Db,
	options: { organizationId: string; provider: ProviderKeyProvider },
): Promise<ProviderKeyRow | null> {
	const [row] = await db
		.select()
		.from(providerKeys)
		.where(
			and(
				eq(providerKeys.organizationId, options.organizationId),
				eq(providerKeys.provider, options.provider),
			),
		)
		.limit(1)
	return row ?? null
}

/** Upserts one active key per org/provider; returns the masked view. */
export async function upsertProviderKey(
	db: Db,
	options: {
		id: string
		organizationId: string
		provider: ProviderKeyProvider
		ciphertext: string
		iv: string
		last4: string
		createdBy?: string | null
	},
): Promise<ProviderKeyView> {
	const [row] = await db
		.insert(providerKeys)
		.values({
			id: options.id,
			organizationId: options.organizationId,
			provider: options.provider,
			ciphertext: options.ciphertext,
			iv: options.iv,
			last4: options.last4,
			status: 'active',
			createdBy: options.createdBy ?? null,
		})
		.onConflictDoUpdate({
			target: [providerKeys.organizationId, providerKeys.provider],
			set: {
				id: options.id,
				ciphertext: options.ciphertext,
				iv: options.iv,
				last4: options.last4,
				status: 'active',
				updatedAt: new Date(),
			},
		})
		.returning()
	return toView(row)
}

/** Revokes (never deletes) a key, so history stays intact. Returns false when absent. */
export async function revokeProviderKey(
	db: Db,
	options: { organizationId: string; provider: ProviderKeyProvider },
): Promise<boolean> {
	const result = await db
		.update(providerKeys)
		.set({ status: 'revoked', updatedAt: new Date() })
		.where(
			and(
				eq(providerKeys.organizationId, options.organizationId),
				eq(providerKeys.provider, options.provider),
			),
		)
	return result.meta.changes > 0
}
