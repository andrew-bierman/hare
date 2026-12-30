// Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID) over @ayepi/push WebCrypto primitives.

import {
	decryptPush,
	encryptPush,
	generateVapidKeys as generateVapidKeysWithLibrary,
	vapidAuthorization,
} from '@ayepi/push'

const subtle = crypto.subtle
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

type Bytes = Uint8Array<ArrayBuffer>

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/
const VAPID_TOKEN_RE = /^vapid t=([^,]+), k=/
const COLLAPSE_WHITESPACE_RE = /\s+/g
const BINARY_CHUNK_SIZE = 0x4000
const AES128GCM_HEADER_BYTES = 86
const AES128GCM_TAG_BYTES = 16
const PADDING_DELIMITER_BYTES = 1
const MAX_ENCRYPTED_BODY_BYTES = 4096
const MAX_PAYLOAD_BYTES =
	MAX_ENCRYPTED_BODY_BYTES - AES128GCM_HEADER_BYTES - AES128GCM_TAG_BYTES - PADDING_DELIMITER_BYTES
const MAX_VAPID_EXP_SECONDS = 24 * 60 * 60
const DEFAULT_VAPID_EXP_SECONDS = 12 * 60 * 60
const PREVIEW_MAX_CHARS = 140

export function base64UrlEncode(bytes: Uint8Array): string {
	let binary = ''
	for (let i = 0; i < bytes.length; i += BINARY_CHUNK_SIZE) {
		binary += String.fromCharCode(...bytes.subarray(i, i + BINARY_CHUNK_SIZE))
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlDecode(value: string): Bytes {
	if (!value || !BASE64URL_PATTERN.test(value)) {
		throw new Error('Invalid base64url value.')
	}
	const stripped = value.replace(/=+$/, '')
	if (stripped.length % 4 === 1) {
		throw new Error('Invalid base64url length.')
	}
	const padded =
		stripped.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (stripped.length % 4)) % 4)
	const binary = atob(padded)
	const out = new Uint8Array(binary.length)
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i)
	}
	return out
}

/** Validates a browser PushSubscription's `p256dh` (65-byte P-256 point) and `auth` (16-byte secret). */
export async function validatePushSubscriptionKeys(options: {
	p256dh: string
	auth: string
}): Promise<string | null> {
	let pub: Bytes
	let authBytes: Bytes
	try {
		pub = base64UrlDecode(options.p256dh)
		authBytes = base64UrlDecode(options.auth)
	} catch {
		return 'Push subscription keys must be base64url-encoded.'
	}
	if (pub.byteLength !== 65 || pub[0] !== 0x04) {
		return 'Invalid p256dh key: expected an uncompressed 65-byte P-256 public key.'
	}
	if (authBytes.byteLength !== 16) {
		return 'Invalid auth secret: expected 16 bytes.'
	}
	try {
		await subtle.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
	} catch {
		return 'Invalid p256dh key: point is not on the P-256 curve.'
	}
	return null
}

/**
 * Generates a standard VAPID P-256 keypair: 65-byte uncompressed public key and 32-byte private
 * scalar `d` (both base64url), matching `web-push generate-vapid-keys`.
 */
export async function generateVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
	return generateVapidKeysWithLibrary()
}

/** Generates a browser-style subscription keypair (`p256dh`, `auth`) plus recipient JWK for tests. */
export async function generatePushSubscriptionKeys(): Promise<{
	p256dh: string
	auth: string
	privateJwk: JsonWebKey
}> {
	const keyPair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
		'deriveBits',
	])) as CryptoKeyPair
	const publicKey = new Uint8Array(
		(await subtle.exportKey('raw', keyPair.publicKey)) as ArrayBuffer,
	)
	const privateJwk = (await subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey
	return {
		p256dh: base64UrlEncode(publicKey),
		auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
		privateJwk,
	}
}

const MAX_VAPID_KEY_CACHE_SIZE = 16
const normalizedVapidPrivateKeyCache = new Map<string, Promise<string>>()

function normalizeVapidPrivateKey(options: {
	privateKeyB64: string
	publicKeyB64: string
}): Promise<string> {
	const cacheKey = `${options.publicKeyB64}\0${options.privateKeyB64}`
	const cached = normalizedVapidPrivateKeyCache.get(cacheKey)
	if (cached) return cached
	const pending = (async () => {
		const priv = base64UrlDecode(options.privateKeyB64)
		if (priv.byteLength === 32) {
			const pub = base64UrlDecode(options.publicKeyB64)
			if (pub.byteLength !== 65 || pub[0] !== 0x04) {
				throw new Error('Invalid VAPID public key: expected 65-byte uncompressed P-256 point.')
			}
			return base64UrlEncode(priv)
		}
		const key = await subtle.importKey(
			'pkcs8',
			priv,
			{ name: 'ECDSA', namedCurve: 'P-256' },
			true,
			['sign'],
		)
		const jwk = (await subtle.exportKey('jwk', key)) as JsonWebKey
		if (!jwk.d) throw new Error('Failed to export VAPID private scalar.')
		return jwk.d
	})().catch((error: unknown) => {
		normalizedVapidPrivateKeyCache.delete(cacheKey)
		throw error
	})
	if (normalizedVapidPrivateKeyCache.size >= MAX_VAPID_KEY_CACHE_SIZE) {
		const oldest = normalizedVapidPrivateKeyCache.keys().next().value
		if (oldest !== undefined) normalizedVapidPrivateKeyCache.delete(oldest)
	}
	normalizedVapidPrivateKeyCache.set(cacheKey, pending)
	return pending
}

/** Derives a valid RFC 8292 VAPID `sub` (`https:` origin or `mailto:`) from a configured URL. */
export function defaultVapidSubject(origin?: string): string | undefined {
	const trimmed = origin?.trim()
	if (!trimmed) return undefined
	if (trimmed.startsWith('mailto:')) return trimmed
	try {
		const parsed = new URL(trimmed)
		return parsed.protocol === 'https:' ? parsed.origin : undefined
	} catch {
		return undefined
	}
}

/** Signs an RFC 8292 VAPID `ES256` JWT for `audience` (the push service origin). */
export async function signVapidJwt(options: {
	publicKeyB64: string
	privateKeyB64: string
	audience: string
	subject: string
	expiresInSeconds?: number
	now?: number
}): Promise<string> {
	if (!options.subject.startsWith('https://') && !options.subject.startsWith('mailto:')) {
		throw new Error('VAPID subject must be an https: or mailto: URI.')
	}
	const ttl = options.expiresInSeconds ?? DEFAULT_VAPID_EXP_SECONDS
	if (ttl <= 0 || ttl > MAX_VAPID_EXP_SECONDS) {
		throw new Error('VAPID expiration must be between 1 and 86400 seconds.')
	}
	const nowSec = options.now ?? Math.floor(Date.now() / 1000)
	const privateKey = await normalizeVapidPrivateKey({
		privateKeyB64: options.privateKeyB64,
		publicKeyB64: options.publicKeyB64,
	})
	const authorization = await vapidAuthorization(
		options.audience,
		{
			publicKey: options.publicKeyB64,
			privateKey,
			subject: options.subject,
		},
		{ lifetime: ttl, now: nowSec * 1000 },
	)
	const match = VAPID_TOKEN_RE.exec(authorization)
	if (!match?.[1]) throw new Error('Failed to build VAPID authorization header.')
	return match[1]
}

async function exportSenderKeySeed(keyPair: CryptoKeyPair): Promise<{
	publicKey: string
	privateKey: string
}> {
	const publicKey = new Uint8Array(
		(await subtle.exportKey('raw', keyPair.publicKey)) as ArrayBuffer,
	)
	const jwk = (await subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey
	if (!jwk.d) throw new Error('Failed to export ephemeral ECDH private scalar.')
	return { publicKey: base64UrlEncode(publicKey), privateKey: jwk.d }
}

/**
 * Encrypts a Web Push payload using RFC 8291 (`aes128gcm`), returning the RFC 8188 framed body
 * (`salt[16] || rs[4] || idlen[1] || as_public[65] || ciphertext`) and content headers.
 */
export async function encryptPushPayload(options: {
	payload: string
	p256dh: string
	auth: string
	salt?: Uint8Array
	ephemeralKeyPair?: CryptoKeyPair
}): Promise<{ body: Bytes; headers: Record<string, string> }> {
	const uaPublic = base64UrlDecode(options.p256dh)
	if (uaPublic.byteLength !== 65 || uaPublic[0] !== 0x04) {
		throw new Error('Invalid recipient p256dh public key.')
	}
	const authSecret = base64UrlDecode(options.auth)
	if (authSecret.byteLength !== 16) {
		throw new Error('Invalid recipient auth secret.')
	}
	const salt = options.salt ? (new Uint8Array(options.salt) as Bytes) : undefined
	if (salt && salt.byteLength !== 16) throw new Error('Salt must be 16 bytes.')
	// UTF-8 emits at most 3 bytes per UTF-16 code unit, so short payloads skip the throwaway encode.
	if (
		options.payload.length * 3 > MAX_PAYLOAD_BYTES &&
		textEncoder.encode(options.payload).byteLength > MAX_PAYLOAD_BYTES
	) {
		throw new Error('Encrypted Web Push payload exceeds 4096-byte RFC 8291 limit.')
	}
	const sender = options.ephemeralKeyPair
		? await exportSenderKeySeed(options.ephemeralKeyPair)
		: undefined
	const body = (await encryptPush(
		options.payload,
		{ p256dh: options.p256dh, auth: options.auth },
		{
			...(salt ? { salt } : {}),
			...(sender ? { sender } : {}),
		},
	)) as Bytes
	if (body.byteLength > MAX_ENCRYPTED_BODY_BYTES) {
		throw new Error('Encrypted Web Push payload exceeds 4096-byte RFC 8291 limit.')
	}
	return {
		body,
		headers: {
			'Content-Encoding': 'aes128gcm',
			'Content-Type': 'application/octet-stream',
		},
	}
}

/** Decrypts an RFC 8291 `aes128gcm` payload body using the recipient's ECDH private JWK. */
export async function decryptPushPayload(options: {
	body: Uint8Array
	p256dh: string
	auth: string
	privateJwk: JsonWebKey
}): Promise<string> {
	if (options.body.byteLength < AES128GCM_HEADER_BYTES + AES128GCM_TAG_BYTES + 1) {
		throw new Error('Encrypted Web Push body is too short.')
	}
	const view = new DataView(options.body.buffer, options.body.byteOffset, options.body.byteLength)
	const rs = view.getUint32(16, false)
	if (rs < 18) throw new Error('Invalid RFC 8188 record size.')
	const idlen = options.body[20] ?? 0
	if (idlen !== 65 || options.body.byteLength < 21 + idlen + AES128GCM_TAG_BYTES + 1) {
		throw new Error('Invalid sender keyid in aes128gcm header.')
	}
	if (!options.privateJwk.d) throw new Error('Missing private key scalar for decryption.')
	const decrypted = await decryptPush(new Uint8Array(options.body), {
		p256dh: options.p256dh,
		auth: options.auth,
		privateKey: options.privateJwk.d,
	})
	return textDecoder.decode(decrypted)
}

/**
 * Builds the JSON notification payload. Message text is omitted completely unless
 * `previewEnabled` is true (default is false: zero message content in the push payload).
 */
export function buildPushPayload(options: {
	title: string
	previewText?: string | null
	previewEnabled: boolean
	url?: string
}): string {
	const payload: Record<string, string> = { title: options.title }
	if (options.previewEnabled && options.previewText) {
		const collapsed = options.previewText.replace(COLLAPSE_WHITESPACE_RE, ' ').trim()
		if (collapsed) {
			if (collapsed.length > PREVIEW_MAX_CHARS) {
				// Drops the first half of an emoji the cut would split in two.
				let end = PREVIEW_MAX_CHARS - 1
				const lastCode = collapsed.charCodeAt(end - 1)
				if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1
				payload.body = `${collapsed.slice(0, end)}…`
			} else {
				payload.body = collapsed
			}
		}
	}
	if (options.url) payload.url = options.url
	return JSON.stringify(payload)
}
