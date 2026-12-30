// Per-org BYOK provider keys (plan §6a): envelope-encrypted at rest under `BYOK_KEK`, one active
// key per org + provider, plaintext never stored or returned. List/get return masked metadata only
// (`last4` + status); decryption happens only in `getOrgProviderKeyForRequest` / `resolveByokKey`
// (runtime, for `vendorKey: "request"`) and `testOrgProviderKey` (validate, then discard).
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './index'
import { orgProviderKeys } from './schema'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const BASE64_ENCODE_CHUNK = 0x4000
const BASE64_RE = /^[A-Za-z0-9+/]+=*$/

function bytesToBase64(bytes: Uint8Array): string {
	let binary = ''
	for (let i = 0; i < bytes.byteLength; i += BASE64_ENCODE_CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_ENCODE_CHUNK))
	}
	return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
	if (!value || !BASE64_RE.test(value)) return null
	try {
		const binary = atob(value)
		const out = new Uint8Array(binary.length)
		for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
		return out
	} catch {
		return null
	}
}

const MAX_CACHED_KEKS = 16
const kekCache = new Map<string, Promise<CryptoKey>>()

/** Imports a base64-encoded 32-byte AES-256-GCM key-encryption key (`BYOK_KEK`), coalescing and caching resolved CryptoKeys. */
function importKek(kek: string): Promise<CryptoKey> {
	const trimmed = kek.trim()
	const cached = kekCache.get(trimmed)
	if (cached) {
		// Refresh LRU recency.
		kekCache.delete(trimmed)
		kekCache.set(trimmed, cached)
		return cached
	}
	const raw = base64ToBytes(trimmed)
	if (!raw || raw.length !== 32) {
		return Promise.reject(new Error('BYOK_KEK must be a base64-encoded 32-byte key.'))
	}
	const pending = crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [
		'encrypt',
		'decrypt',
	])
	if (kekCache.size >= MAX_CACHED_KEKS) {
		const oldest = kekCache.keys().next().value
		if (oldest !== undefined) kekCache.delete(oldest)
	}
	kekCache.set(trimmed, pending)
	void pending.catch(() => {
		if (kekCache.get(trimmed) === pending) kekCache.delete(trimmed)
	})
	return pending
}

/** AAD binding a stored key to its org and provider, so a row copied to another org fails to decrypt. */
export function byokKeyAad(organizationId: string, provider: string): string {
	return `${organizationId}:${provider}`
}

async function encryptKey(
	kek: string,
	plaintext: string,
	aad: string,
): Promise<{ ciphertext: string; iv: string }> {
	const key = await importKek(kek)
	const iv = new Uint8Array(12)
	crypto.getRandomValues(iv)
	const encrypted = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: encoder.encode(aad) },
		key,
		encoder.encode(plaintext),
	)
	return { ciphertext: bytesToBase64(new Uint8Array(encrypted)), iv: bytesToBase64(iv) }
}

async function decryptKey(
	kek: string,
	ciphertext: string,
	iv: string,
	aad: string,
): Promise<string> {
	const key = await importKek(kek)
	const ciphertextBytes = base64ToBytes(ciphertext)
	const ivBytes = base64ToBytes(iv)
	if (!ciphertextBytes || !ivBytes || ivBytes.length !== 12) {
		throw new Error('Malformed encrypted BYOK key.')
	}
	const decrypted = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: ivBytes, additionalData: encoder.encode(aad) },
		key,
		ciphertextBytes,
	)
	return decoder.decode(decrypted)
}

function assertProvider(provider: string): string {
	const trimmed = provider.trim()
	if (!trimmed) throw new RangeError('provider must not be empty')
	return trimmed
}

/** The secrets one provider is called with. At least one is set. */
export interface ByokCredential {
	/** The provider's own key. */
	apiKey: string | null
	/** Authenticates to the customer's Cloudflare AI Gateway, which may hold the provider keys itself. */
	gatewayToken: string | null
}

/** Marks an encrypted value that holds a `ByokCredential`; any other is a provider key on its own. */
const CREDENTIAL_PREFIX = 'hare-credential:v1:'

/** The value to encrypt and its masked tail. A key with no gateway token is stored as it is. */
function packCredential(options: { plaintext: string | null; gatewayToken?: string | null }) {
	const apiKey = options.plaintext?.trim() ? options.plaintext : null
	const gatewayToken = normalizeOptionalText(options.gatewayToken)
	const visible = apiKey ?? gatewayToken
	if (!visible) throw new RangeError('BYOK key must not be empty')
	return {
		secret: gatewayToken
			? CREDENTIAL_PREFIX + JSON.stringify({ apiKey, gatewayToken } satisfies ByokCredential)
			: visible,
		last4: visible.slice(-4),
	}
}

function unpackCredential(secret: string): ByokCredential {
	if (!secret.startsWith(CREDENTIAL_PREFIX)) return { apiKey: secret, gatewayToken: null }
	const { apiKey, gatewayToken } = JSON.parse(
		secret.slice(CREDENTIAL_PREFIX.length),
	) as ByokCredential
	return { apiKey, gatewayToken }
}

function normalizeOptionalText(value: string | null | undefined): string | null {
	const trimmed = value?.trim()
	return trimmed ? trimmed : null
}

/** Masked metadata safe to return to clients: never includes ciphertext, IV, or plaintext. */
export interface OrgProviderKeyMetadata {
	id: string
	organizationId: string
	provider: string
	last4: string
	gatewayId: string | null
	baseUrl: string | null
	status: 'active' | 'revoked'
	verifiedAt: Date | null
	rotatedAt: Date | null
	createdBy: string | null
	createdAt: Date
	updatedAt: Date
}

const METADATA_COLUMNS = {
	id: orgProviderKeys.id,
	organizationId: orgProviderKeys.organizationId,
	provider: orgProviderKeys.provider,
	last4: orgProviderKeys.last4,
	gatewayId: orgProviderKeys.gatewayId,
	baseUrl: orgProviderKeys.baseUrl,
	status: orgProviderKeys.status,
	verifiedAt: orgProviderKeys.verifiedAt,
	rotatedAt: orgProviderKeys.rotatedAt,
	createdBy: orgProviderKeys.createdBy,
	createdAt: orgProviderKeys.createdAt,
	updatedAt: orgProviderKeys.updatedAt,
} as const

function toMetadata(row: typeof orgProviderKeys.$inferSelect): OrgProviderKeyMetadata {
	return {
		id: row.id,
		organizationId: row.organizationId,
		provider: row.provider,
		last4: row.last4,
		gatewayId: row.gatewayId,
		baseUrl: row.baseUrl,
		status: row.status,
		verifiedAt: row.verifiedAt,
		rotatedAt: row.rotatedAt,
		createdBy: row.createdBy,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	}
}

async function findRow(db: Db, organizationId: string, provider: string) {
	const [row] = await db
		.select()
		.from(orgProviderKeys)
		.where(
			and(
				eq(orgProviderKeys.organizationId, organizationId),
				eq(orgProviderKeys.provider, provider),
			),
		)
		.limit(1)
	return row ?? null
}

/**
 * Adds (or replaces) the org's key for `provider`, envelope-encrypted under `kek`. Returns masked
 * metadata only; the plaintext is used solely to encrypt and is never stored or returned.
 */
export async function addOrgProviderKey(
	db: Db,
	options: {
		organizationId: string
		provider: string
		/** The provider's own key; null when the customer's gateway holds it and only `gatewayToken` is needed. */
		plaintext: string | null
		gatewayToken?: string | null
		kek: string
		gatewayId?: string | null
		baseUrl?: string | null
		createdBy?: string
		now?: Date
	},
): Promise<OrgProviderKeyMetadata> {
	const provider = assertProvider(options.provider)
	const { secret, last4 } = packCredential(options)
	const gatewayId = normalizeOptionalText(options.gatewayId)
	const baseUrl = normalizeOptionalText(options.baseUrl)
	const now = options.now ?? new Date()
	const { ciphertext, iv } = await encryptKey(
		options.kek,
		secret,
		byokKeyAad(options.organizationId, provider),
	)
	const id = crypto.randomUUID()
	const [row] = await db
		.insert(orgProviderKeys)
		.values({
			id,
			organizationId: options.organizationId,
			provider,
			ciphertext,
			iv,
			last4,
			gatewayId,
			baseUrl,
			status: 'active',
			verifiedAt: null,
			rotatedAt: null,
			createdBy: options.createdBy ?? null,
			createdAt: now,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: [orgProviderKeys.organizationId, orgProviderKeys.provider],
			set: {
				ciphertext,
				iv,
				last4,
				gatewayId,
				baseUrl,
				status: 'active',
				verifiedAt: null,
				rotatedAt: null,
				updatedAt: now,
			},
		})
		.returning()
	if (!row) throw new Error('Failed to store BYOK key')
	return toMetadata(row)
}

/** Masked metadata for one org + provider, or null when none is stored. Never returns plaintext. */
export async function getOrgProviderKey(
	db: Db,
	options: { organizationId: string; provider: string },
): Promise<OrgProviderKeyMetadata | null> {
	const provider = assertProvider(options.provider)
	const [row] = await db
		.select(METADATA_COLUMNS)
		.from(orgProviderKeys)
		.where(
			and(
				eq(orgProviderKeys.organizationId, options.organizationId),
				eq(orgProviderKeys.provider, provider),
			),
		)
		.limit(1)
	return row ?? null
}

/** Masked metadata for every key of an org. Never returns plaintext. */
export async function listOrgProviderKeys(
	db: Db,
	options: { organizationId: string },
): Promise<OrgProviderKeyMetadata[]> {
	return db
		.select(METADATA_COLUMNS)
		.from(orgProviderKeys)
		.where(eq(orgProviderKeys.organizationId, options.organizationId))
		.orderBy(orgProviderKeys.provider)
}

/**
 * Replaces an existing key, and any gateway token, with new ones, marking `rotatedAt` and clearing `verifiedAt`
 * (the new key is unverified until `testOrgProviderKey`). Throws when no key exists to rotate.
 */
export async function rotateOrgProviderKey(
	db: Db,
	options: {
		organizationId: string
		provider: string
		/** The provider's own key; null when the customer's gateway holds it and only `gatewayToken` is needed. */
		plaintext: string | null
		gatewayToken?: string | null
		kek: string
		gatewayId?: string | null
		baseUrl?: string | null
		now?: Date
	},
): Promise<OrgProviderKeyMetadata> {
	const provider = assertProvider(options.provider)
	const { secret, last4 } = packCredential(options)
	const now = options.now ?? new Date()
	const { ciphertext, iv } = await encryptKey(
		options.kek,
		secret,
		byokKeyAad(options.organizationId, provider),
	)
	const [row] = await db
		.update(orgProviderKeys)
		.set({
			ciphertext,
			iv,
			last4,
			...(options.gatewayId !== undefined && {
				gatewayId: normalizeOptionalText(options.gatewayId),
			}),
			...(options.baseUrl !== undefined && {
				baseUrl: normalizeOptionalText(options.baseUrl),
			}),
			status: 'active',
			verifiedAt: null,
			rotatedAt: now,
			updatedAt: now,
		})
		.where(
			and(
				eq(orgProviderKeys.organizationId, options.organizationId),
				eq(orgProviderKeys.provider, provider),
			),
		)
		.returning()
	if (!row) throw new Error(`No BYOK key for ${provider} to rotate`)
	return toMetadata(row)
}

/** Marks the org's key for `provider` revoked (fail-closed: request resolution refuses it). */
export async function revokeOrgProviderKey(
	db: Db,
	options: { organizationId: string; provider: string; now?: Date },
): Promise<boolean> {
	const provider = assertProvider(options.provider)
	const result = await db
		.update(orgProviderKeys)
		.set({ status: 'revoked', verifiedAt: null, updatedAt: options.now ?? new Date() })
		.where(
			and(
				eq(orgProviderKeys.organizationId, options.organizationId),
				eq(orgProviderKeys.provider, provider),
			),
		)
	return ((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0
}

/** Deletes the org's key for `provider`. Returns whether a row was removed. */
export async function deleteOrgProviderKey(
	db: Db,
	options: { organizationId: string; provider: string },
): Promise<boolean> {
	const provider = assertProvider(options.provider)
	const result = await db
		.delete(orgProviderKeys)
		.where(
			and(
				eq(orgProviderKeys.organizationId, options.organizationId),
				eq(orgProviderKeys.provider, provider),
			),
		)
	return ((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0
}

export type ByokKeyTestResult =
	| { ok: true }
	| { ok: false; reason: 'missing' | 'revoked' | 'decrypt_failed' }
	| { ok: false; reason: 'invalid' | 'unreachable'; detail?: string }

/** The stored key and where it is used, as handed to a provider check. Never persisted or returned. */
export interface ByokKeyUnderTest extends ByokCredential {
	baseUrl: string | null
	gatewayId: string | null
}

/**
 * What a provider check concluded: the key works, the provider refused it, or the provider could not be
 * asked (so nothing was learned about the key). `detail` is shown to an admin and must not hold the key.
 */
export type ByokKeyVerdict =
	{ status: 'valid' } | { status: 'invalid' | 'unreachable'; detail?: string }

/**
 * Validates the stored key against the provider via `validate` (a provider ping) without persisting
 * plaintext: the decrypted key is passed to `validate` and discarded. A key the provider accepts stamps
 * `verifiedAt` and one it refuses clears it; an unreachable provider (or a check that throws) leaves it as
 * it was. Never returns the plaintext.
 */
export async function testOrgProviderKey(
	db: Db,
	options: {
		organizationId: string
		provider: string
		kek: string
		validate: (key: ByokKeyUnderTest) => Promise<ByokKeyVerdict> | ByokKeyVerdict
		now?: Date
	},
): Promise<ByokKeyTestResult> {
	const provider = assertProvider(options.provider)
	const row = await findRow(db, options.organizationId, provider)
	if (!row) return { ok: false, reason: 'missing' }
	if (row.status === 'revoked') return { ok: false, reason: 'revoked' }
	let credential: ByokCredential
	try {
		credential = unpackCredential(
			await decryptKey(
				options.kek,
				row.ciphertext,
				row.iv,
				byokKeyAad(options.organizationId, provider),
			),
		)
	} catch {
		return { ok: false, reason: 'decrypt_failed' }
	}
	let verdict: ByokKeyVerdict
	try {
		verdict = await options.validate({
			...credential,
			baseUrl: row.baseUrl,
			gatewayId: row.gatewayId,
		})
	} catch {
		verdict = { status: 'unreachable' }
	}
	if (verdict.status === 'unreachable') {
		return { ok: false, reason: 'unreachable', ...(verdict.detail && { detail: verdict.detail }) }
	}
	const now = options.now ?? new Date()
	// The provider took a while to answer: stamp the verdict only on the key it is about. Every write of a
	// key has a fresh IV, so a key replaced meanwhile no longer matches.
	const stamped = await db
		.update(orgProviderKeys)
		.set({ verifiedAt: verdict.status === 'valid' ? now : null, updatedAt: now })
		.where(
			and(
				eq(orgProviderKeys.organizationId, options.organizationId),
				eq(orgProviderKeys.provider, provider),
				eq(orgProviderKeys.iv, row.iv),
				eq(orgProviderKeys.status, 'active'),
			),
		)
		.returning({ id: orgProviderKeys.id })
	if (stamped.length === 0) {
		return {
			ok: false,
			reason: 'unreachable',
			detail: 'The key changed while it was being tested. Test it again.',
		}
	}
	return verdict.status === 'valid'
		? { ok: true }
		: { ok: false, reason: 'invalid', ...(verdict.detail && { detail: verdict.detail }) }
}

export type ByokKeyResolution =
	| ({ status: 'ok'; gatewayId: string | null; baseUrl: string | null } & ByokCredential)
	| { status: 'missing' | 'revoked' | 'invalid' }

async function resolveRowForRequest(
	row: typeof orgProviderKeys.$inferSelect | null | undefined,
	organizationId: string,
	provider: string,
	kek: string,
): Promise<ByokKeyResolution> {
	if (!row) return { status: 'missing' }
	if (row.status === 'revoked') return { status: 'revoked' }
	try {
		const credential = unpackCredential(
			await decryptKey(kek, row.ciphertext, row.iv, byokKeyAad(organizationId, provider)),
		)
		return { status: 'ok', ...credential, gatewayId: row.gatewayId, baseUrl: row.baseUrl }
	} catch {
		return { status: 'invalid' }
	}
}

/**
 * Resolves the org's key for one request (`vendorKey: "request"`). Fail-closed: returns a
 * non-`ok` status when the key is missing, revoked, or undecryptable (wrong KEK / tampered /
 * copied from another org) — callers must fail the turn rather than fall through to credits.
 */
export async function getOrgProviderKeyForRequest(
	db: Db,
	options: { organizationId: string; provider: string; kek: string },
): Promise<ByokKeyResolution> {
	const provider = assertProvider(options.provider)
	const row = await findRow(db, options.organizationId, provider)
	return resolveRowForRequest(row, options.organizationId, provider, options.kek)
}

const BYOK_LOOKUP_CHUNK = 90

/**
 * Batch-resolves the org's keys for `providers` in minimal D1 round-trips and decrypts them
 * concurrently, keyed by normalized provider name. Fail-closed per provider.
 */
export async function getOrgProviderKeysForRequest(
	db: Db,
	options: { organizationId: string; providers: readonly string[]; kek: string },
): Promise<Map<string, ByokKeyResolution>> {
	const uniqueProviders = [...new Set(options.providers.map((p) => assertProvider(p)))]
	const resolved = new Map<string, ByokKeyResolution>()
	if (uniqueProviders.length === 0) return resolved

	const rowsByProvider = new Map<string, typeof orgProviderKeys.$inferSelect>()
	if (uniqueProviders.length <= BYOK_LOOKUP_CHUNK) {
		const rows = await db
			.select()
			.from(orgProviderKeys)
			.where(
				and(
					eq(orgProviderKeys.organizationId, options.organizationId),
					inArray(orgProviderKeys.provider, uniqueProviders),
				),
			)
		for (const row of rows) rowsByProvider.set(row.provider, row)
	} else {
		const chunks: string[][] = []
		for (let i = 0; i < uniqueProviders.length; i += BYOK_LOOKUP_CHUNK) {
			chunks.push(uniqueProviders.slice(i, i + BYOK_LOOKUP_CHUNK))
		}
		const chunkResults = await Promise.all(
			chunks.map((chunk) =>
				db
					.select()
					.from(orgProviderKeys)
					.where(
						and(
							eq(orgProviderKeys.organizationId, options.organizationId),
							inArray(orgProviderKeys.provider, chunk),
						),
					),
			),
		)
		for (const rows of chunkResults) {
			for (const row of rows) rowsByProvider.set(row.provider, row)
		}
	}
	const entries = await Promise.all(
		uniqueProviders.map(
			async (provider) =>
				[
					provider,
					await resolveRowForRequest(
						rowsByProvider.get(provider),
						options.organizationId,
						provider,
						options.kek,
					),
				] as const,
		),
	)
	for (const [provider, state] of entries) resolved.set(provider, state)
	return resolved
}

/** Error thrown by `resolveByokKey`; `code` distinguishes missing / revoked / invalid. */
export class ByokKeyError extends Error {
	readonly code: 'missing' | 'revoked' | 'invalid'
	constructor(code: 'missing' | 'revoked' | 'invalid', provider: string) {
		super(`BYOK key for ${provider} is ${code}`)
		this.name = 'ByokKeyError'
		this.code = code
	}
}

/**
 * Decrypts the org's key for `provider` or throws `ByokKeyError` (fail-closed: missing,
 * revoked, or undecryptable). The plaintext exists only in the caller's memory for the turn.
 */
export async function resolveByokKey(
	db: Db,
	options: { organizationId: string; provider: string; kek: string },
): Promise<string> {
	const resolved = await getOrgProviderKeyForRequest(db, options)
	if (resolved.status === 'ok' && resolved.apiKey) return resolved.apiKey
	throw new ByokKeyError(
		resolved.status === 'ok' ? 'missing' : resolved.status,
		assertProvider(options.provider),
	)
}
