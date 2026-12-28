import { createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
	APPLE_CLIENT_SECRET_AUDIENCE,
	APPLE_CLIENT_SECRET_TTL_SECONDS,
	createAppleClientSecret,
} from '../src/lib/apple-client-secret'

const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgqk7f886wKQMOrCir
mQE+OlLh8loszXzCwcLlJlcmX1OhRANCAARC10vIHMk3rPCBgg6LdN0XEg+BumT0
4iT7KhWN+cLKRmzJM7KWKUGlP8PUkhqBZ5YmhRAuWsxPej4aFNZTiXw/
-----END PRIVATE KEY-----`

const options = {
	clientId: 'test.client.id',
	teamId: 'TEAM123456',
	keyId: 'KEY1234567',
	now: 1_700_000_000_000,
}

function decode(part: string) {
	return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>
}

function verifyJwt(token: string) {
	const [header, payload, signature] = token.split('.')
	if (!header || !payload || !signature) throw new Error('Malformed JWT')
	const publicKey = createPublicKey(createPrivateKey(PRIVATE_KEY))
		.export({ type: 'spki', format: 'pem' })
		.toString()
	return {
		valid: verify(
			'sha256',
			Buffer.from(`${header}.${payload}`),
			{ key: publicKey, dsaEncoding: 'ieee-p1363' },
			Buffer.from(signature, 'base64url'),
		),
		header: decode(header),
		payload: decode(payload),
	}
}

describe('Apple client secret', () => {
	it('uses Apple as audience and stays under the six-month validity limit', () => {
		expect(APPLE_CLIENT_SECRET_AUDIENCE).toBe('https://appleid.apple.com')
		expect(APPLE_CLIENT_SECRET_TTL_SECONDS).toBe(15_552_000)
		expect(APPLE_CLIENT_SECRET_TTL_SECONDS).toBeLessThanOrEqual(180 * 24 * 60 * 60)
	})

	it('builds a verifiable ES256 JWT with the expected claims', () => {
		const token = createAppleClientSecret({ ...options, privateKey: PRIVATE_KEY })
		const verified = verifyJwt(token)
		expect(verified.valid).toBe(true)
		expect(verified.header).toEqual({ alg: 'ES256', kid: 'KEY1234567' })
		expect(verified.payload).toEqual({
			iss: 'TEAM123456',
			iat: 1_700_000_000,
			exp: 1_700_000_000 + APPLE_CLIENT_SECRET_TTL_SECONDS,
			aud: 'https://appleid.apple.com',
			sub: 'test.client.id',
		})
	})

	it('accepts escaped one-line private keys and a surrounding newline', () => {
		const escaped = JSON.stringify(PRIVATE_KEY)
		const token = createAppleClientSecret({
			...options,
			privateKey: `  ${escaped}\n`,
		})
		expect(verifyJwt(token).valid).toBe(true)
	})
})
