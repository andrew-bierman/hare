// AES-256-GCM envelope encryption for static MCP server header secrets, following the
// webhook secret envelope pattern in ./webhooks.ts.
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function bytesToBase64(bytes: Uint8Array): string {
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
	if (!value || !/^[A-Za-z0-9+/]+=*$/.test(value)) return null
	try {
		const binary = atob(value)
		const out = new Uint8Array(binary.length)
		for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
		return out
	} catch {
		return null
	}
}

/** Imports a base64-encoded 32-byte AES-256-GCM key-encryption key (`MCP_SECRET_KEK`). */
async function importKek(kek: string): Promise<CryptoKey> {
	const raw = base64ToBytes(kek.trim())
	if (!raw || raw.length !== 32) {
		throw new Error('MCP_SECRET_KEK must be a base64-encoded 32-byte key.')
	}
	return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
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
