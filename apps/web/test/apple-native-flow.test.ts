import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { createAuth, NATIVE_CLIENT } from '../src/lib/auth'

const BASE = 'https://hare.test'

type TestAuthEnv = Parameters<typeof createAuth>[0]

const appleTestEnv = (overrides: Record<string, unknown>): TestAuthEnv => ({
	...env,
	APPLE_CLIENT_ID: 'com.example.hare.web',
	APPLE_CLIENT_SECRET: 'test-apple-client-secret',
	APPLE_APP_BUNDLE_IDENTIFIER: 'com.example.hare',
	...overrides,
})

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function sha256Hex(value: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

/** An Apple ID token as the app's `ASAuthorizationAppleIDProvider` request produces one: `nonce` is the
 * SHA-256 hex digest of the raw nonce the app sends to `/api/auth/sign-in/social`. */
async function makeAppleIdToken(options: {
	sub: string
	email: string
	auditor: string
	hashedNonce: string
}) {
	const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
	const kid = `test-apple-${options.sub}`
	const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }
	const token = await new SignJWT({
		email: options.email,
		email_verified: 'true',
		is_private_email: 'true',
		nonce: options.hashedNonce,
		name: 'Apple Relay User',
	})
		.setProtectedHeader({ alg: 'RS256', kid })
		.setIssuer('https://appleid.apple.com')
		.setAudience(options.auditor)
		.setSubject(options.sub)
		.setIssuedAt()
		.setExpirationTime('5m')
		.sign(privateKey)
	return { token, jwk }
}

async function withAppleJwks<T>(jwk: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
	const originalFetch = globalThis.fetch
	globalThis.fetch = (async (
		input: Parameters<typeof fetch>[0],
		init?: Parameters<typeof fetch>[1],
	) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		if (url === 'https://appleid.apple.com/auth/keys') return Response.json({ keys: [jwk] })
		return originalFetch(input, init)
	}) as typeof fetch
	try {
		return await fn()
	} finally {
		globalThis.fetch = originalFetch
	}
}

function cookieHeader(res: Response) {
	const map = new Map<string, string>()
	const setCookies =
		typeof res.headers.getSetCookie === 'function'
			? res.headers.getSetCookie()
			: res.headers.get('set-cookie')
				? [res.headers.get('set-cookie') as string]
				: []
	for (const sc of setCookies) {
		const first = sc.split(';')[0]?.trim()
		const equals = first?.indexOf('=') ?? -1
		if (first && equals > 0) map.set(first.slice(0, equals), first)
	}
	return [...map.values()].join('; ')
}

async function pkcePair() {
	const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')
	const challenge = btoa(
		String.fromCharCode(
			...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
		),
	)
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')
	return { verifier, challenge }
}

describe('native Sign in with Apple contract (hare-apple app payload)', () => {
	it('turns an Apple identity token into a session and then hare-apple PKCE bearer tokens', async () => {
		const testAuth = createAuth(appleTestEnv({ HARE_LAUNCHED: 'true' }))
		const sub = `001234.native.apple.${crypto.randomUUID()}`
		const email = `native-apple-${crypto.randomUUID()}@privaterelay.appleid.com`
		const rawNonce = 'a'.repeat(64)
		const { token, jwk } = await makeAppleIdToken({
			sub,
			email,
			auditor: 'com.example.hare',
			hashedNonce: await sha256Hex(rawNonce),
		})

		const signInRes = await withAppleJwks(jwk, () =>
			testAuth.handler(
				new Request(`${BASE}/api/auth/sign-in/social`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						provider: 'apple',
						idToken: {
							token,
							nonce: rawNonce,
							user: {
								name: { firstName: 'Ada', lastName: 'Lovelace' },
								email,
							},
						},
					}),
				}),
			),
		)
		expect(signInRes.status).toBe(200)
		const signIn = await signInRes.json<{
			redirect: boolean
			user: { name: string; email: string }
		}>()
		expect(signIn.redirect).toBe(false)
		expect(signIn.user).toMatchObject({ name: 'Ada Lovelace', email })
		const cookie = cookieHeader(signInRes)
		expect(cookie).toContain('better-auth.session_token=')

		const { verifier, challenge } = await pkcePair()
		const authorizeUrl = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
			client_id: NATIVE_CLIENT.clientId,
			response_type: 'code',
			redirect_uri: NATIVE_CLIENT.redirectUri,
			scope: NATIVE_CLIENT.scopes.join(' '),
			state: 'apple-native-state',
			code_challenge: challenge,
			code_challenge_method: 'S256',
		})}`
		const authorizeRes = await exports.default.fetch(authorizeUrl, {
			headers: { cookie },
			redirect: 'manual',
		})
		const location = new URL(authorizeRes.headers.get('location') ?? '', BASE)
		expect(`${location.protocol}//${location.host}${location.pathname}`).toBe(
			NATIVE_CLIENT.redirectUri,
		)
		expect(location.searchParams.get('state')).toBe('apple-native-state')
		const code = location.searchParams.get('code') ?? ''
		expect(code).toBeTruthy()

		const tokenRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: NATIVE_CLIENT.clientId,
				grant_type: 'authorization_code',
				code,
				redirect_uri: NATIVE_CLIENT.redirectUri,
				code_verifier: verifier,
				resource: `${BASE}/api/v1`,
			}),
		})
		expect(tokenRes.status).toBe(200)
		const tokens = await tokenRes.json<{ access_token: string; refresh_token: string }>()
		expect(tokens.access_token).toBeTruthy()
		expect(tokens.refresh_token).toBeTruthy()

		const meRes = await exports.default.fetch(`${BASE}/api/v1/me`, {
			headers: { authorization: `Bearer ${tokens.access_token}` },
		})
		expect(meRes.status).toBe(200)
	}, 120_000)

	it('signs in without a Services ID or client secret, on the bundle identifier alone', async () => {
		const testAuth = createAuth(
			appleTestEnv({
				APPLE_CLIENT_ID: undefined,
				APPLE_CLIENT_SECRET: undefined,
				HARE_LAUNCHED: 'true',
			}),
		)
		const rawNonce = 'c'.repeat(64)
		const { token, jwk } = await makeAppleIdToken({
			sub: `001234.native.apple.only.${crypto.randomUUID()}`,
			email: `native-apple-only-${crypto.randomUUID()}@privaterelay.appleid.com`,
			auditor: 'com.example.hare',
			hashedNonce: await sha256Hex(rawNonce),
		})
		const res = await withAppleJwks(jwk, () =>
			testAuth.handler(
				new Request(`${BASE}/api/auth/sign-in/social`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ provider: 'apple', idToken: { token, nonce: rawNonce } }),
				}),
			),
		)
		expect(res.status).toBe(200)
	}, 120_000)

	it('refuses a raw nonce when the token carries a different Apple nonce', async () => {
		const testAuth = createAuth(appleTestEnv({ HARE_LAUNCHED: 'true' }))
		const rawNonce = 'b'.repeat(64)
		const { token, jwk } = await makeAppleIdToken({
			sub: `001234.native.apple.bad.${crypto.randomUUID()}`,
			email: `native-apple-bad-${crypto.randomUUID()}@privaterelay.appleid.com`,
			auditor: 'com.example.hare',
			hashedNonce: await sha256Hex('a'.repeat(64)),
		})
		const res = await withAppleJwks(jwk, () =>
			testAuth.handler(
				new Request(`${BASE}/api/auth/sign-in/social`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						provider: 'apple',
						idToken: { token, nonce: rawNonce },
					}),
				}),
			),
		)
		expect(res.status).toBe(401)
	})

	it('accepts a repeat sign-in without user name/email and tokens issued for either bundle id or web client id', async () => {
		const testAuth = createAuth(appleTestEnv({ HARE_LAUNCHED: 'true' }))
		const sub = `001234.native.apple.repeat.${crypto.randomUUID()}`
		const email = `native-apple-repeat-${crypto.randomUUID()}@privaterelay.appleid.com`
		for (const auditor of ['com.example.hare', 'com.example.hare.web']) {
			const rawNonce = crypto.randomUUID()
			const { token, jwk } = await makeAppleIdToken({
				sub,
				email,
				auditor,
				hashedNonce: await sha256Hex(rawNonce),
			})
			const res = await withAppleJwks(jwk, () =>
				testAuth.handler(
					new Request(`${BASE}/api/auth/sign-in/social`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							provider: 'apple',
							idToken: { token, nonce: rawNonce },
						}),
					}),
				),
			)
			expect(res.status).toBe(200)
			expect(cookieHeader(res)).toContain('better-auth.session_token=')
		}
	})
})
