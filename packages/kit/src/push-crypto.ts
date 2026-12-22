// Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID) over pure WebCrypto, with zero external deps.

const subtle = crypto.subtle
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

type Bytes = Uint8Array<ArrayBuffer>

function ecdhDeriveParams(publicKey: CryptoKey): SubtleCryptoDeriveKeyAlgorithm {
	return { name: 'ECDH', public: publicKey } as unknown as SubtleCryptoDeriveKeyAlgorithm
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/
const RECORD_SIZE = 4096
const MAX_ENCRYPTED_BODY_BYTES = 4096
const MAX_VAPID_EXP_SECONDS = 24 * 60 * 60
const DEFAULT_VAPID_EXP_SECONDS = 12 * 60 * 60
const PREVIEW_MAX_CHARS = 140

export function base64UrlEncode(bytes: Uint8Array): string {
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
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
	return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)) as Bytes
}

function concat(...parts: Uint8Array[]): Bytes {
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
	const out = new Uint8Array(total) as Bytes
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.byteLength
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
	const keyPair = (await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
		'sign',
		'verify',
	])) as CryptoKeyPair
	const publicKey = new Uint8Array(
		(await subtle.exportKey('raw', keyPair.publicKey)) as ArrayBuffer,
	)
	const jwk = (await subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey
	if (!jwk.d) throw new Error('Failed to export VAPID private scalar.')
	return {
		publicKey: base64UrlEncode(publicKey),
		privateKey: jwk.d,
	}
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

async function importVapidPrivateKey(options: {
	privateKeyB64: string
	publicKeyB64: string
}): Promise<CryptoKey> {
	const priv = base64UrlDecode(options.privateKeyB64)
	if (priv.byteLength === 32) {
		const pub = base64UrlDecode(options.publicKeyB64)
		if (pub.byteLength !== 65 || pub[0] !== 0x04) {
			throw new Error('Invalid VAPID public key: expected 65-byte uncompressed P-256 point.')
		}
		const jwk: JsonWebKey = {
			kty: 'EC',
			crv: 'P-256',
			x: base64UrlEncode(pub.slice(1, 33)),
			y: base64UrlEncode(pub.slice(33, 65)),
			d: base64UrlEncode(priv),
			ext: false,
		}
		return subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
	}
	return subtle.importKey('pkcs8', priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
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
	const now = options.now ?? Math.floor(Date.now() / 1000)
	const header = base64UrlEncode(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
	const payload = base64UrlEncode(
		textEncoder.encode(
			JSON.stringify({
				aud: options.audience,
				exp: now + ttl,
				sub: options.subject,
			}),
		),
	)
	const key = await importVapidPrivateKey({
		privateKeyB64: options.privateKeyB64,
		publicKeyB64: options.publicKeyB64,
	})
	const signature = await subtle.sign(
		{ name: 'ECDSA', hash: 'SHA-256' },
		key,
		textEncoder.encode(`${header}.${payload}`),
	)
	return `${header}.${payload}.${base64UrlEncode(new Uint8Array(signature))}`
}

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, byteLength: number): Promise<Bytes> {
	const key = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
	const bits = await subtle.deriveBits(
		{ name: 'HKDF', hash: 'SHA-256', salt, info },
		key,
		byteLength * 8,
	)
	return new Uint8Array(bits) as Bytes
}

async function deriveAes128GcmKeyAndNonce(options: {
	ecdhSecret: Bytes
	uaPublic: Bytes
	asPublic: Bytes
	authSecret: Bytes
	salt: Bytes
	usage: 'encrypt' | 'decrypt'
}): Promise<{ aesKey: CryptoKey; nonce: Bytes }> {
	// RFC 8291 §3.3 / §3.4: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
	const keyInfo = concat(
		textEncoder.encode('WebPush: info\0') as Bytes,
		options.uaPublic,
		options.asPublic,
	)
	const ikm = await hkdf(options.ecdhSecret, options.authSecret, keyInfo, 32)
	// RFC 8188 §2.2 / §2.3: CEK (16 bytes) and Nonce (12 bytes)
	const cek = await hkdf(
		ikm,
		options.salt,
		textEncoder.encode('Content-Encoding: aes128gcm\0') as Bytes,
		16,
	)
	const nonce = await hkdf(
		ikm,
		options.salt,
		textEncoder.encode('Content-Encoding: nonce\0') as Bytes,
		12,
	)
	const aesKey = await subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, [options.usage])
	return { aesKey, nonce }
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
	const salt = options.salt
		? (new Uint8Array(options.salt) as Bytes)
		: (crypto.getRandomValues(new Uint8Array(16)) as Bytes)
	if (salt.byteLength !== 16) throw new Error('Salt must be 16 bytes.')

	const ephemeral =
		options.ephemeralKeyPair ??
		((await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
			'deriveBits',
		])) as CryptoKeyPair)
	const asPublic = new Uint8Array(
		(await subtle.exportKey('raw', ephemeral.publicKey)) as ArrayBuffer,
	) as Bytes
	const uaKey = await subtle.importKey(
		'raw',
		uaPublic,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		[],
	)
	const ecdhSecret = new Uint8Array(
		await subtle.deriveBits(ecdhDeriveParams(uaKey), ephemeral.privateKey, 256),
	) as Bytes

	const { aesKey, nonce } = await deriveAes128GcmKeyAndNonce({
		ecdhSecret,
		uaPublic,
		asPublic,
		authSecret,
		salt,
		usage: 'encrypt',
	})

	// RFC 8188 §2: single final record terminated by padding delimiter 0x02.
	const paddedPlaintext = concat(
		textEncoder.encode(options.payload) as Bytes,
		new Uint8Array([0x02]),
	)
	const ciphertext = new Uint8Array(
		await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, paddedPlaintext),
	) as Bytes

	// RFC 8188 §2.1 header: salt (16) || rs (4, uint32 BE) || idlen (1) || keyid (65)
	const header = new Uint8Array(16 + 4 + 1 + asPublic.byteLength) as Bytes
	header.set(salt, 0)
	new DataView(header.buffer).setUint32(16, RECORD_SIZE, false)
	header[20] = asPublic.byteLength
	header.set(asPublic, 21)

	const body = concat(header, ciphertext)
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
	if (options.body.byteLength < 86 + 17) {
		throw new Error('Encrypted Web Push body is too short.')
	}
	const salt = new Uint8Array(options.body.slice(0, 16)) as Bytes
	const view = new DataView(options.body.buffer, options.body.byteOffset, options.body.byteLength)
	const rs = view.getUint32(16, false)
	if (rs < 18) throw new Error('Invalid RFC 8188 record size.')
	const idlen = options.body[20] ?? 0
	if (idlen !== 65 || options.body.byteLength < 21 + idlen + 17) {
		throw new Error('Invalid sender keyid in aes128gcm header.')
	}
	const asPublic = new Uint8Array(options.body.slice(21, 21 + idlen)) as Bytes
	const ciphertext = new Uint8Array(options.body.slice(21 + idlen)) as Bytes
	const uaPublic = base64UrlDecode(options.p256dh)
	const authSecret = base64UrlDecode(options.auth)

	const uaPrivate = await subtle.importKey(
		'jwk',
		options.privateJwk,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		['deriveBits'],
	)
	const asPublicKey = await subtle.importKey(
		'raw',
		asPublic,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		[],
	)
	const ecdhSecret = new Uint8Array(
		await subtle.deriveBits(ecdhDeriveParams(asPublicKey), uaPrivate, 256),
	) as Bytes

	const { aesKey, nonce } = await deriveAes128GcmKeyAndNonce({
		ecdhSecret,
		uaPublic,
		asPublic,
		authSecret,
		salt,
		usage: 'decrypt',
	})

	const decrypted = new Uint8Array(
		await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aesKey, ciphertext),
	)
	// Strip trailing 0x00 padding octets and verify the 0x02 final-record delimiter (RFC 8188 §2).
	let end = decrypted.byteLength - 1
	while (end >= 0 && decrypted[end] === 0x00) end--
	if (end < 0 || decrypted[end] !== 0x02) {
		throw new Error('Missing RFC 8188 final-record padding delimiter (0x02).')
	}
	return textDecoder.decode(decrypted.subarray(0, end))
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
	const collapsed = options.previewText?.replace(/\s+/g, ' ').trim()
	if (options.previewEnabled && collapsed) {
		payload.body =
			collapsed.length > PREVIEW_MAX_CHARS
				? `${collapsed.slice(0, PREVIEW_MAX_CHARS - 1)}…`
				: collapsed
	}
	if (options.url) payload.url = options.url
	return JSON.stringify(payload)
}
