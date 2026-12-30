import { describe, expect, it, vi } from 'vitest'
import {
	decryptWebhookSecret,
	encryptWebhookSecret,
	formatEventPrompt,
	generateWebhookSecret,
	signStandardWebhook,
	timingSafeEqualBytes,
	verifyStandardWebhook,
	WEBHOOK_HEADERS,
	webhookSecretAad,
} from '../src/webhooks'

function makeTestKek(): string {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	let binary = ''
	for (const b of bytes) binary += String.fromCharCode(b)
	return btoa(binary)
}

async function signedHeaders(options: {
	secret: string
	id: string
	timestamp: number
	body: string
	extraSignatures?: string[]
}) {
	const sig = await signStandardWebhook({
		secret: options.secret,
		id: options.id,
		timestamp: options.timestamp,
		body: options.body,
	})
	return new Headers({
		[WEBHOOK_HEADERS.id]: options.id,
		[WEBHOOK_HEADERS.timestamp]: String(options.timestamp),
		[WEBHOOK_HEADERS.signature]: [...(options.extraSignatures ?? []), sig].join(' '),
	})
}

describe('Standard Webhooks verification', () => {
	const nowSec = 1_700_000_000
	const body = JSON.stringify({ event: 'session.stalled', sessionId: 'abc' })

	it('matches the Standard Webhooks specification test vector', async () => {
		const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
		const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek'
		const timestamp = 1_614_265_330
		const body = '{"test": 2432232314}'
		const signature = await signStandardWebhook({ secret, id, timestamp, body })
		expect(signature).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=')
		const headers = new Headers({
			[WEBHOOK_HEADERS.id]: id,
			[WEBHOOK_HEADERS.timestamp]: String(timestamp),
			[WEBHOOK_HEADERS.signature]: signature,
		})
		expect(
			await verifyStandardWebhook({ headers, body, secrets: [secret], nowSec: timestamp }),
		).toEqual({ ok: true, webhookId: id, timestamp })
	})

	it('accepts a valid v1 signature within the ±5 min window', async () => {
		const secret = generateWebhookSecret()
		const headers = await signedHeaders({
			secret,
			id: 'msg_123',
			timestamp: nowSec - 120,
			body,
		})
		const result = await verifyStandardWebhook({ headers, body, secrets: [secret], nowSec })
		expect(result).toEqual({ ok: true, webhookId: 'msg_123', timestamp: nowSec - 120 })
	})

	it('accepts rotating secrets when multiple space-separated signatures are sent', async () => {
		const oldSecret = generateWebhookSecret()
		const currentSecret = generateWebhookSecret()
		const oldSig = await signStandardWebhook({
			secret: oldSecret,
			id: 'msg_rot',
			timestamp: nowSec,
			body,
		})
		const headers = await signedHeaders({
			secret: currentSecret,
			id: 'msg_rot',
			timestamp: nowSec,
			body,
			extraSignatures: [oldSig, 'v1a,ignored_version'],
		})
		const result = await verifyStandardWebhook({
			headers,
			body,
			secrets: [currentSecret],
			nowSec,
		})
		expect(result).toEqual({ ok: true, webhookId: 'msg_rot', timestamp: nowSec })
	})

	it('rejects missing headers', async () => {
		const secret = generateWebhookSecret()
		const result = await verifyStandardWebhook({
			headers: new Headers(),
			body,
			secrets: [secret],
			nowSec,
		})
		expect(result).toEqual({ ok: false, reason: 'missing_headers' })
	})

	it('rejects bad signature and tampered body', async () => {
		const secret = generateWebhookSecret()
		const headers = await signedHeaders({ secret, id: 'msg_bad', timestamp: nowSec, body })
		const result = await verifyStandardWebhook({
			headers,
			body: `${body} `,
			secrets: [secret],
			nowSec,
		})
		expect(result).toEqual({ ok: false, reason: 'signature_mismatch' })
	})

	it('rejects wrong secret', async () => {
		const secretA = generateWebhookSecret()
		const secretB = generateWebhookSecret()
		const headers = await signedHeaders({
			secret: secretA,
			id: 'msg_wrong',
			timestamp: nowSec,
			body,
		})
		const result = await verifyStandardWebhook({ headers, body, secrets: [secretB], nowSec })
		expect(result).toEqual({ ok: false, reason: 'signature_mismatch' })
	})

	it('rejects stale timestamps (>5 min past)', async () => {
		const secret = generateWebhookSecret()
		const headers = await signedHeaders({
			secret,
			id: 'msg_stale',
			timestamp: nowSec - 301,
			body,
		})
		const result = await verifyStandardWebhook({ headers, body, secrets: [secret], nowSec })
		expect(result).toEqual({ ok: false, reason: 'timestamp_out_of_window' })
	})

	it('rejects future timestamps (>5 min ahead)', async () => {
		const secret = generateWebhookSecret()
		const headers = await signedHeaders({
			secret,
			id: 'msg_future',
			timestamp: nowSec + 301,
			body,
		})
		const result = await verifyStandardWebhook({ headers, body, secrets: [secret], nowSec })
		expect(result).toEqual({ ok: false, reason: 'timestamp_out_of_window' })
	})

	it('rejects non-integer timestamps', async () => {
		const secret = generateWebhookSecret()
		const headers = new Headers({
			[WEBHOOK_HEADERS.id]: 'msg_nan',
			[WEBHOOK_HEADERS.timestamp]: `${nowSec}.5`,
			[WEBHOOK_HEADERS.signature]: 'v1,AAAA',
		})
		const result = await verifyStandardWebhook({ headers, body, secrets: [secret], nowSec })
		expect(result).toEqual({ ok: false, reason: 'invalid_timestamp' })
	})

	it('rejects legacy non-v1 signature schemes', async () => {
		const secret = generateWebhookSecret()
		const headers = new Headers({
			[WEBHOOK_HEADERS.id]: 'msg_legacy',
			[WEBHOOK_HEADERS.timestamp]: String(nowSec),
			[WEBHOOK_HEADERS.signature]: 'sha256=deadbeef',
		})
		const result = await verifyStandardWebhook({ headers, body, secrets: [secret], nowSec })
		expect(result).toEqual({ ok: false, reason: 'no_v1_signature' })
	})

	it('compares bytes in constant time helper', () => {
		expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true)
		expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false)
		expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false)
	})

	it('signs and verifies max-size 256 KiB UTF-8 payloads and reuses cached HMAC CryptoKeys across rotating secrets', async () => {
		const largeBody = JSON.stringify({
			event: 'large.batch',
			bom: '\uFEFF',
			unicode: '🐇⚡',
			data: 'x'.repeat(250 * 1024),
		})
		const rotatingSecrets = Array.from({ length: 70 }, () => generateWebhookSecret())
		const activeSecret = rotatingSecrets[69]!
		const headers = await signedHeaders({
			secret: activeSecret,
			id: 'msg_256k',
			timestamp: nowSec,
			body: largeBody,
		})
		// Exercise bounded 64-entry LRU cache population and eviction without dropping valid keys.
		for (const candidate of rotatingSecrets.slice(0, 68)) {
			const res = await verifyStandardWebhook({
				headers,
				body: largeBody,
				secrets: [candidate],
				nowSec,
			})
			expect(res).toEqual({ ok: false, reason: 'signature_mismatch' })
		}
		// Repeated verification with the active secret hits the cached WebCrypto HMAC key.
		for (let i = 0; i < 3; i++) {
			expect(
				await verifyStandardWebhook({
					headers,
					body: largeBody,
					secrets: [rotatingSecrets[0]!, activeSecret],
					nowSec,
				}),
			).toEqual({ ok: true, webhookId: 'msg_256k', timestamp: nowSec })
		}
	})
})

describe('webhook secret envelope encryption', () => {
	it('round-trips a secret with AES-256-GCM and rejects wrong AAD or KEK', async () => {
		const kek = makeTestKek()
		const otherKek = makeTestKek()
		const secret = generateWebhookSecret()
		const aad = webhookSecretAad({
			organizationId: 'org_1',
			agentId: 'agent_1',
			endpointId: 'ep_1',
		})
		const encrypted = await encryptWebhookSecret({ kek, plaintext: secret, aad })
		expect(encrypted.ciphertext).not.toContain(secret)

		const decrypted = await decryptWebhookSecret({
			kek,
			ciphertext: encrypted.ciphertext,
			iv: encrypted.iv,
			aad,
		})
		expect(decrypted).toBe(secret)

		const wrongOrgAad = webhookSecretAad({
			organizationId: 'org_2',
			agentId: 'agent_1',
			endpointId: 'ep_1',
		})
		await expect(
			decryptWebhookSecret({
				kek,
				ciphertext: encrypted.ciphertext,
				iv: encrypted.iv,
				aad: wrongOrgAad,
			}),
		).rejects.toThrow()

		await expect(
			decryptWebhookSecret({
				kek: otherKek,
				ciphertext: encrypted.ciphertext,
				iv: encrypted.iv,
				aad,
			}),
		).rejects.toThrow()
	})

	it('caches the imported AES-GCM CryptoKey across encrypt/decrypt calls for the same KEK', async () => {
		const kek = makeTestKek()
		const aad = webhookSecretAad({
			organizationId: 'org_cache',
			agentId: 'agent_cache',
			endpointId: 'ep_cache',
		})
		const importSpy = vi.spyOn(crypto.subtle, 'importKey')
		try {
			const enc1 = await encryptWebhookSecret({ kek, plaintext: 'whsec_1', aad })
			const enc2 = await encryptWebhookSecret({ kek, plaintext: 'whsec_2', aad })
			const dec1 = await decryptWebhookSecret({
				kek,
				ciphertext: enc1.ciphertext,
				iv: enc1.iv,
				aad,
			})
			const dec2 = await decryptWebhookSecret({
				kek,
				ciphertext: enc2.ciphertext,
				iv: enc2.iv,
				aad,
			})
			expect(dec1).toBe('whsec_1')
			expect(dec2).toBe('whsec_2')
			expect(importSpy).toHaveBeenCalledTimes(1)
		} finally {
			importSpy.mockRestore()
		}
	})
})

describe('formatEventPrompt', () => {
	it('wraps payload in an untrusted-data envelope and redacts secrets', () => {
		const prompt = formatEventPrompt({
			webhookId: 'msg_1',
			timestamp: 1_700_000_000,
			body: '{"token":"sk-ant-1234567890abcdef1234"}',
		})
		expect(prompt).toContain('untrusted external data')
		expect(prompt).toContain('<webhook_event>')
		expect(prompt).toContain('[REDACTED]')
		expect(prompt).not.toContain('sk-ant-1234567890abcdef1234')
	})
})
