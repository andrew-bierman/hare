// AES-256-GCM envelope encryption for static MCP server header secrets, following the
// webhook secret envelope pattern in ./webhooks.ts.
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const BASE64_RE = /^[A-Za-z0-9+/]+=*$/
const BINARY_CHUNK_SIZE = 0x4000

function bytesToBase64(bytes: Uint8Array): string {
	let binary = ''
	for (let i = 0; i < bytes.length; i += BINARY_CHUNK_SIZE) {
		binary += String.fromCharCode(...bytes.subarray(i, i + BINARY_CHUNK_SIZE))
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

const MAX_KEK_CACHE_SIZE = 16
const kekCache = new Map<string, Promise<CryptoKey>>()

/** Imports and caches a base64-encoded 32-byte AES-256-GCM key-encryption key (`MCP_SECRET_KEK`). */
function importKek(kek: string): Promise<CryptoKey> {
	const trimmed = kek.trim()
	const cached = kekCache.get(trimmed)
	if (cached) {
		if (kekCache.size > 1) {
			kekCache.delete(trimmed)
			kekCache.set(trimmed, cached)
		}
		return cached
	}
	const raw = base64ToBytes(trimmed)
	if (!raw || raw.length !== 32) {
		return Promise.reject(new Error('MCP_SECRET_KEK must be a base64-encoded 32-byte key.'))
	}
	const pending = crypto.subtle
		.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
		.catch((error: unknown) => {
			kekCache.delete(trimmed)
			throw error
		})
	if (kekCache.size >= MAX_KEK_CACHE_SIZE) {
		const oldest = kekCache.keys().next().value
		if (oldest !== undefined) kekCache.delete(oldest)
	}
	kekCache.set(trimmed, pending)
	return pending
}

/** Builds the AAD binding an encrypted MCP header secret to its org, agent, and server. */
export function mcpHeaderSecretAad(options: {
	organizationId: string
	agentId: string
	serverName: string
}): string {
	return `${options.organizationId}:${options.agentId}:${options.serverName}`
}

/** Envelope-encrypts an MCP header secret with AES-256-GCM, a random 96-bit IV, and org/agent/server AAD. */
export async function encryptMcpHeaderSecret(options: {
	kek: string
	plaintext: string
	aad: string
}): Promise<{ ciphertext: string; iv: string }> {
	const key = await importKek(options.kek)
	const iv = new Uint8Array(12)
	crypto.getRandomValues(iv)
	const encrypted = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: encoder.encode(options.aad) },
		key,
		encoder.encode(options.plaintext),
	)
	return {
		ciphertext: bytesToBase64(new Uint8Array(encrypted)),
		iv: bytesToBase64(iv),
	}
}

/** Decrypts an envelope-encrypted MCP header secret; throws if the KEK or AAD does not match. */
export async function decryptMcpHeaderSecret(options: {
	kek: string
	ciphertext: string
	iv: string
	aad: string
}): Promise<string> {
	const key = await importKek(options.kek)
	const ciphertextBytes = base64ToBytes(options.ciphertext)
	const ivBytes = base64ToBytes(options.iv)
	if (!ciphertextBytes || !ivBytes || ivBytes.length !== 12) {
		throw new Error('Malformed encrypted MCP header secret.')
	}
	const decrypted = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: ivBytes, additionalData: encoder.encode(options.aad) },
		key,
		ciphertextBytes,
	)
	return decoder.decode(decrypted)
}
