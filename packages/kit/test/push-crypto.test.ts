import { describe, expect, it } from 'vitest'
import {
	base64UrlDecode,
	base64UrlEncode,
	buildPushPayload,
	decryptPushPayload,
	defaultVapidSubject,
	encryptPushPayload,
	generatePushSubscriptionKeys,
	generateVapidKeys,
	signVapidJwt,
	validatePushSubscriptionKeys,
} from '../src/push-crypto'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey(
		'raw',
		keyBytes,
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	return new Uint8Array(await crypto.subtle.sign('HMAC', key, data))
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
	let offset = 0
	for (const p of parts) {
		out.set(p, offset)
		offset += p.byteLength
	}
	return out
}

describe('Web Push RFC 8291 (aes128gcm) & RFC 8292 (VAPID)', () => {
	it('produces an RFC 8188/8291 aes128gcm payload independently verifiable with raw HMAC-SHA256', async () => {
		const sub = await generatePushSubscriptionKeys()
		const message = JSON.stringify({ title: 'Planner', url: '/chat/agent-1' })
		const encrypted = await encryptPushPayload({
			payload: message,
			p256dh: sub.p256dh,
			auth: sub.auth,
		})

		expect(encrypted.headers).toEqual({
			'Content-Encoding': 'aes128gcm',
			'Content-Type': 'application/octet-stream',
		})

		// Verify binary RFC 8188 §2.1 header layout: salt(16) || rs(4 BE) || idlen(1) || keyid(65)
		const salt = encrypted.body.slice(0, 16)
		const rs = new DataView(
			encrypted.body.buffer,
			encrypted.body.byteOffset,
			encrypted.body.byteLength,
		).getUint32(16, false)
		const idlen = encrypted.body[20]
		const asPublic = encrypted.body.slice(21, 86)
		const ciphertext = encrypted.body.slice(86)

		expect(rs).toBe(4096)
		expect(idlen).toBe(65)
		expect(asPublic[0]).toBe(0x04)

		// Independent RFC 5869 HKDF Extract + Expand via raw HMAC-SHA256 (not calling decryptPushPayload)
		const uaPublic = base64UrlDecode(sub.p256dh)
		const authSecret = base64UrlDecode(sub.auth)
		const uaPrivateKey = await crypto.subtle.importKey(
			'jwk',
			sub.privateJwk,
			{ name: 'ECDH', namedCurve: 'P-256' },
			false,
			['deriveBits'],
		)
		const asPublicKey = await crypto.subtle.importKey(
			'raw',
			asPublic,
			{ name: 'ECDH', namedCurve: 'P-256' },
			false,
			[],
		)
		const ecdhSecret = new Uint8Array(
			await crypto.subtle.deriveBits(
				{ name: 'ECDH', public: asPublicKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
				uaPrivateKey,
				256,
			),
		)

		const prkKey = await hmacSha256(authSecret, ecdhSecret)
		const keyInfo = concatBytes(
			encoder.encode('WebPush: info\0'),
			uaPublic,
			asPublic,
			new Uint8Array([1]),
		)
		const ikm = await hmacSha256(prkKey, keyInfo)
		const prk = await hmacSha256(salt, ikm)
		const cek = (
			await hmacSha256(
				prk,
				concatBytes(encoder.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])),
			)
		).slice(0, 16)
		const nonce = (
			await hmacSha256(
				prk,
				concatBytes(encoder.encode('Content-Encoding: nonce\0'), new Uint8Array([1])),
			)
		).slice(0, 12)

		const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, [
			'decrypt',
		])
		const padded = new Uint8Array(
			await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aesKey, ciphertext),
		)
		expect(padded.at(-1)).toBe(0x02)
		expect(decoder.decode(padded.subarray(0, padded.byteLength - 1))).toBe(message)

		// Also verify decryptPushPayload agrees and rejects tampered ciphertext
		expect(
			await decryptPushPayload({
				body: encrypted.body,
				p256dh: sub.p256dh,
				auth: sub.auth,
				privateJwk: sub.privateJwk,
			}),
		).toBe(message)

		const tampered = new Uint8Array(encrypted.body)
		tampered[tampered.byteLength - 1] ^= 0xff
		await expect(
			decryptPushPayload({
				body: tampered,
				p256dh: sub.p256dh,
				auth: sub.auth,
				privateJwk: sub.privateJwk,
			}),
		).rejects.toThrow()
	})

	it('matches the RFC 8291 Appendix A known-answer vector byte-for-byte', async () => {
		const receiverPublic = base64UrlDecode(
			'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
		)
		const senderPublic = base64UrlDecode(
			'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
		)
		const senderJwk: JsonWebKey = {
			kty: 'EC',
			crv: 'P-256',
			x: base64UrlEncode(senderPublic.slice(1, 33)),
			y: base64UrlEncode(senderPublic.slice(33, 65)),
			d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
			ext: true,
		}
		const senderPrivateKey = await crypto.subtle.importKey(
			'jwk',
			senderJwk,
			{ name: 'ECDH', namedCurve: 'P-256' },
			true,
			['deriveBits'],
		)
		const senderPublicKey = await crypto.subtle.importKey(
			'raw',
			senderPublic,
			{ name: 'ECDH', namedCurve: 'P-256' },
			true,
			[],
		)
		const expectedBody = base64UrlDecode(
			'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
		)
		const p256dh =
			'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'
		const auth = 'BTBZMqHH6r4Tts7J_aSIgg'
		const encrypted = await encryptPushPayload({
			payload: 'When I grow up, I want to be a watermelon',
			p256dh,
			auth,
			salt: base64UrlDecode('DGv6ra1nlYgDCS1FRnbzlw'),
			ephemeralKeyPair: { privateKey: senderPrivateKey, publicKey: senderPublicKey },
		})
		expect(encrypted.body).toEqual(expectedBody)

		const receiverJwk: JsonWebKey = {
			kty: 'EC',
			crv: 'P-256',
			x: base64UrlEncode(receiverPublic.slice(1, 33)),
			y: base64UrlEncode(receiverPublic.slice(33, 65)),
			d: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
			ext: true,
		}
		expect(
			await decryptPushPayload({ body: expectedBody, p256dh, auth, privateJwk: receiverJwk }),
		).toBe('When I grow up, I want to be a watermelon')
	})

	it('generates standard 65-byte/32-byte VAPID keys and signs verifiable ES256 JWTs', async () => {
		const vapid = await generateVapidKeys()
		expect(base64UrlDecode(vapid.publicKey).byteLength).toBe(65)
		expect(base64UrlDecode(vapid.publicKey)[0]).toBe(0x04)
		expect(base64UrlDecode(vapid.privateKey).byteLength).toBe(32)

		const jwt = await signVapidJwt({
			publicKeyB64: vapid.publicKey,
			privateKeyB64: vapid.privateKey,
			audience: 'https://fcm.googleapis.com',
			subject: 'https://hare.example',
			now: 1_700_000_000,
			expiresInSeconds: 3600,
		})
		const [headerB64, payloadB64, sigB64] = jwt.split('.')
		expect(headerB64 && payloadB64 && sigB64).toBeTruthy()
		expect(JSON.parse(decoder.decode(base64UrlDecode(headerB64!)))).toEqual({
			typ: 'JWT',
			alg: 'ES256',
		})
		expect(JSON.parse(decoder.decode(base64UrlDecode(payloadB64!)))).toEqual({
			aud: 'https://fcm.googleapis.com',
			exp: 1_700_003_600,
			sub: 'https://hare.example',
		})

		const verifyKey = await crypto.subtle.importKey(
			'raw',
			base64UrlDecode(vapid.publicKey),
			{ name: 'ECDSA', namedCurve: 'P-256' },
			false,
			['verify'],
		)
		const valid = await crypto.subtle.verify(
			{ name: 'ECDSA', hash: 'SHA-256' },
			verifyKey,
			base64UrlDecode(sigB64!),
			encoder.encode(`${headerB64}.${payloadB64}`),
		)
		expect(valid).toBe(true)

		const forgedPayload = base64UrlEncode(
			encoder.encode(
				JSON.stringify({
					aud: 'https://evil.example',
					exp: 1_700_003_600,
					sub: 'https://hare.example',
				}),
			),
		)
		const forgedValid = await crypto.subtle.verify(
			{ name: 'ECDSA', hash: 'SHA-256' },
			verifyKey,
			base64UrlDecode(sigB64!),
			encoder.encode(`${headerB64}.${forgedPayload}`),
		)
		expect(forgedValid).toBe(false)

		await expect(
			signVapidJwt({
				publicKeyB64: vapid.publicKey,
				privateKeyB64: vapid.privateKey,
				audience: 'https://fcm.googleapis.com',
				subject: 'http://insecure.example',
			}),
		).rejects.toThrow(/https: or mailto:/)

		await expect(
			signVapidJwt({
				publicKeyB64: vapid.publicKey,
				privateKeyB64: vapid.privateKey,
				audience: 'https://fcm.googleapis.com',
				subject: 'mailto:ops@hare.example',
				expiresInSeconds: 90_000,
			}),
		).rejects.toThrow(/86400/)
	})

	it('validates subscription keys and omits message content unless previews are enabled', async () => {
		const valid = await generatePushSubscriptionKeys()
		expect(await validatePushSubscriptionKeys({ p256dh: valid.p256dh, auth: valid.auth })).toBe(
			null,
		)

		// Off-curve 65-byte point with 0x04 prefix
		const offCurve = new Uint8Array(65)
		offCurve[0] = 0x04
		expect(
			await validatePushSubscriptionKeys({
				p256dh: base64UrlEncode(offCurve),
				auth: valid.auth,
			}),
		).toMatch(/P-256/)

		expect(
			await validatePushSubscriptionKeys({
				p256dh: valid.p256dh,
				auth: base64UrlEncode(new Uint8Array(12)),
			}),
		).toMatch(/16 bytes/)

		const secretReply = 'CONFIDENTIAL: launch code is 49201 and should never leak by default.'
		const noPreview = JSON.parse(
			buildPushPayload({
				title: 'Assistant',
				previewText: secretReply,
				previewEnabled: false,
				url: '/chat/agent-1',
			}),
		) as Record<string, unknown>
		expect(noPreview).toEqual({ title: 'Assistant', url: '/chat/agent-1' })
		expect(noPreview).not.toHaveProperty('body')

		const longReply = `  ${'word '.repeat(50)}  `
		const withPreview = JSON.parse(
			buildPushPayload({
				title: 'Assistant',
				previewText: longReply,
				previewEnabled: true,
				url: '/chat/agent-1',
			}),
		) as { title: string; body: string; url: string }
		expect(withPreview.body.length).toBeLessThanOrEqual(140)
		expect(withPreview.body.endsWith('…')).toBe(true)

		// The cut falls inside the emoji, which is dropped whole.
		const { body } = JSON.parse(
			buildPushPayload({
				title: 'Assistant',
				previewText: `${'a'.repeat(138)}🐇 and more`,
				previewEnabled: true,
			}),
		) as { body: string }
		// Compared as a boolean: half an emoji in a failure message breaks the test runner's own channel.
		expect(body === `${'a'.repeat(138)}…`).toBe(true)

		expect(defaultVapidSubject('https://hare.example/some/path')).toBe('https://hare.example')
		expect(defaultVapidSubject('mailto:ops@hare.example')).toBe('mailto:ops@hare.example')
		expect(defaultVapidSubject('http://localhost:5173')).toBeUndefined()
	})

	it('round-trips multi-kilobyte base64url buffers cleanly', () => {
		const bytes = new Uint8Array(4096)
		for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff
		const encoded = base64UrlEncode(bytes)
		expect(encoded).not.toMatch(/[+/=]/)
		expect(base64UrlDecode(encoded)).toEqual(bytes)
	})
})
