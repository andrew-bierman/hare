// BYOK (bring-your-own-key) helpers: provider mapping, fee math, masking, and
// AES-256-GCM envelope encryption for provider keys. Pure functions only; the
// gateway wiring that consumes them lives in apps/hare-agents.

/** Providers Hare can route a gateway catalog model to with an org's own key. */
export const BYOK_PROVIDERS = ['anthropic', 'openai', 'google'] as const
export type ByokProvider = (typeof BYOK_PROVIDERS)[number]

/** The BYOK provider for a gateway catalog model id (`anthropic/*`, `openai/*`, `google/*`), else null. */
export function providerForModelId(modelId: string): ByokProvider | null {
	const prefix = modelId.split('/')[0]
	return (BYOK_PROVIDERS as readonly string[]).includes(prefix ?? '')
		? (prefix as ByokProvider)
		: null
}

/** The fee for a BYOK step: `max(floor, ceil(base * feeBps / 10000))`, in integer micro-USD. */
export function byokFeeMicroUsd(options: {
	baseMicroUsd: number
	feeBps: number
	floorMicroUsd: number
}): number {
	const { baseMicroUsd, feeBps, floorMicroUsd } = options
	if (!Number.isSafeInteger(baseMicroUsd) || baseMicroUsd < 0)
		throw new RangeError('BYOK base cost must be a non-negative safe integer')
	if (!Number.isSafeInteger(feeBps) || feeBps < 0)
		throw new RangeError('BYOK fee must be a non-negative safe integer')
	if (!Number.isSafeInteger(floorMicroUsd) || floorMicroUsd < 0)
		throw new RangeError('BYOK fee floor must be a non-negative safe integer')
	const fee = Math.ceil((baseMicroUsd * feeBps) / 10_000)
	return Math.max(fee, floorMicroUsd)
}

/** Masks a provider key for display: only the last four characters are ever shown. */
export function maskProviderKey(plaintext: string): string {
	const last4 = plaintext.slice(-4)
	return `••••${last4}`
}

/** AAD binding an encrypted provider key to its org and provider, so a row copied to another org fails. */
export function providerKeyAad(options: { organizationId: string; provider: string }): string {
	return `${options.organizationId}:${options.provider}`
}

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

async function importKek(kek: string): Promise<CryptoKey> {
	const raw = base64ToBytes(kek.trim())
	if (!raw || raw.length !== 32) throw new Error('BYOK_KEK must be a base64-encoded 32-byte key.')
	return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

/** Envelope-encrypts a provider key with AES-256-GCM, a random 96-bit IV, and org/provider AAD. */
export async function encryptProviderKey(options: {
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
	return { ciphertext: bytesToBase64(new Uint8Array(encrypted)), iv: bytesToBase64(iv) }
}

/** Decrypts an envelope-encrypted provider key; throws if the KEK or AAD does not match. */
export async function decryptProviderKey(options: {
	kek: string
	ciphertext: string
	iv: string
	aad: string
}): Promise<string> {
	const key = await importKek(options.kek)
	const ciphertextBytes = base64ToBytes(options.ciphertext)
	const ivBytes = base64ToBytes(options.iv)
	if (!ciphertextBytes || !ivBytes || ivBytes.length !== 12)
		throw new Error('Malformed encrypted provider key.')
	const decrypted = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: ivBytes, additionalData: encoder.encode(options.aad) },
		key,
		ciphertextBytes,
	)
	return decoder.decode(decrypted)
}

/** Validates a provider key shape before it is stored; returns the trimmed key. */
export function validateProviderKey(plaintext: string): string {
	const trimmed = plaintext.trim()
	if (trimmed.length < 8 || trimmed.length > 512 || /\s/.test(trimmed))
		throw new Error('Provider key must be 8–512 characters with no whitespace.')
	return trimmed
}
