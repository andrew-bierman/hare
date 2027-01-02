import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '@hare/data'
import { account } from '@hare/data/auth-schema'
import { appleTokens } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import { createAuth, NATIVE_CLIENT } from '../src/lib/auth'
import { revokeAppleTokens } from '../src/lib/apple-tokens'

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

/** An Apple that knows one app code, and records what it is asked. */
async function fakeApple(options: { jwk: JsonWebKey; idToken: string; revoke?: number[] }) {
	const calls: Array<{ path: string; form: Record<string, string> }> = []
	const originalFetch = globalThis.fetch
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input))
		if (url.origin !== 'https://appleid.apple.com') return originalFetch(input, init)
		if (url.pathname === '/auth/keys') return Response.json({ keys: [options.jwk] })
		const form = Object.fromEntries(new URLSearchParams(String(init?.body)))
		calls.push({ path: url.pathname, form })
		if (url.pathname === '/auth/revoke')
			return new Response(null, { status: options.revoke?.shift() ?? 200 })
		return form.code === 'good-code'
			? Response.json({ refresh_token: 'app-refresh', id_token: options.idToken })
			: Response.json({ error: 'invalid_grant' }, { status: 400 })
	}) as typeof fetch
	return { calls, restore: () => void (globalThis.fetch = originalFetch) }
}

describe('Apple tokens for account deletion', () => {
	const db = createDb(env.DB)

	async function keyedEnv(overrides: Record<string, unknown> = {}) {
		const { privateKey } = (await crypto.subtle.generateKey(
			{ name: 'ECDSA', namedCurve: 'P-256' },
			true,
			['sign', 'verify'],
		)) as CryptoKeyPair
		const der = (await crypto.subtle.exportKey('pkcs8', privateKey)) as ArrayBuffer
		const pem = btoa(String.fromCharCode(...new Uint8Array(der)))
		return appleTestEnv({
			HARE_LAUNCHED: 'true',
			APPLE_CLIENT_SECRET: undefined,
			APPLE_TEAM_ID: 'TEAM',
			APPLE_KEY_ID: 'KEY',
			APPLE_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,
			...overrides,
		})
	}

	async function appSignIn(options: { testEnv: TestAuthEnv; code?: string; tokenSub?: string }) {
		const sub = `001234.token.${crypto.randomUUID()}`
		const email = `${crypto.randomUUID()}@privaterelay.appleid.com`
		const nonce = 'b'.repeat(64)
		const identity = { email, auditor: 'com.example.hare', hashedNonce: await sha256Hex(nonce) }
		const { token, jwk } = await makeAppleIdToken({ sub, ...identity })
		const answered = await makeAppleIdToken({ sub: options.tokenSub ?? sub, ...identity })
		const apple = await fakeApple({ jwk, idToken: answered.token })
		try {
			const response = await createAuth(options.testEnv).handler(
				new Request(`${BASE}/api/auth/sign-in/social`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						provider: 'apple',
						idToken: { token, nonce },
						...(options.code && { additionalData: { authorizationCode: options.code } }),
					}),
				}),
			)
			expect(response.status).toBe(200)
			const { user } = await response.json<{ user: { id: string } }>()
			const kept = await db.select().from(appleTokens).where(eq(appleTokens.userId, user.id))
			return { userId: user.id, cookie: cookieHeader(response), kept, calls: apple.calls }
		} finally {
			apple.restore()
		}
	}

	const secretOf = (form: Record<string, string>) =>
		JSON.parse(atob(form.client_secret!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')))

	it('trades the app code for a refresh token with the bundle id, and keeps it', async () => {
		const { kept, calls } = await appSignIn({ testEnv: await keyedEnv(), code: 'good-code' })
		expect(kept).toMatchObject([{ client: 'app', refreshToken: 'app-refresh' }])
		expect(calls).toHaveLength(1)
		expect(calls[0]).toMatchObject({
			path: '/auth/token',
			form: { client_id: 'com.example.hare', grant_type: 'authorization_code', code: 'good-code' },
		})
		expect(secretOf(calls[0]!.form)).toMatchObject({ iss: 'TEAM', sub: 'com.example.hare' })
	})

	it.each([
		['Apple refuses the code', { code: 'bad-code' }, {}, 1],
		['the code is another person', { code: 'good-code', tokenSub: 'someone-else' }, {}, 1],
		['the app sent no code', {}, {}, 0],
		['there is no key', { code: 'good-code' }, { APPLE_PRIVATE_KEY: undefined }, 0],
	])(
		'still signs in, and records access without a token, when %s',
		async (_, options, overrides, asked) => {
			const { kept, calls } = await appSignIn({ testEnv: await keyedEnv(overrides), ...options })
			expect(kept).toMatchObject([{ client: 'app', refreshToken: null }])
			expect(calls).toHaveLength(asked)
		},
	)

	it('revokes each token with the client id it was issued to', async () => {
		const { jwk } = await makeAppleIdToken({ sub: 's', email: 'e', auditor: 'a', hashedNonce: 'n' })
		const apple = await fakeApple({ jwk, idToken: '' })
		try {
			expect(
				await revokeAppleTokens((await keyedEnv()) as never, [
					{ client: 'app', refreshToken: 'of-app' },
					{ client: 'web', refreshToken: 'of-web' },
				]),
			).toBe(true)
		} finally {
			apple.restore()
		}
		const asked = apple.calls.map(({ path, form }) => [
			path,
			form.client_id,
			form.token,
			form.token_type_hint,
			secretOf(form).sub,
		])
		expect(asked.sort()).toEqual([
			['/auth/revoke', 'com.example.hare', 'of-app', 'refresh_token', 'com.example.hare'],
			['/auth/revoke', 'com.example.hare.web', 'of-web', 'refresh_token', 'com.example.hare.web'],
		])
	})

	it.each([
		['after an outage', [503, 503, 200], true, 3],
		['but gives up when it lasts', [503, 503, 503], false, 3],
		['not when Apple refuses', [400, 200], false, 1],
	])('tries again %s', async (_, revoke, expected, asked) => {
		const { jwk } = await makeAppleIdToken({ sub: 's', email: 'e', auditor: 'a', hashedNonce: 'n' })
		const apple = await fakeApple({ jwk, idToken: '', revoke: [...revoke] })
		try {
			const tokens = [{ client: 'app' as const, refreshToken: 'of-app' }]
			expect(await revokeAppleTokens((await keyedEnv()) as never, tokens)).toBe(expected)
			expect(apple.calls).toHaveLength(asked)
		} finally {
			apple.restore()
		}
	})

	it('reports failure, without asking Apple, when the key is missing or unusable', async () => {
		const tokens = [{ client: 'app' as const, refreshToken: 'of-app' }]
		for (const key of [undefined, 'not a key'])
			expect(
				await revokeAppleTokens((await keyedEnv({ APPLE_PRIVATE_KEY: key })) as never, tokens),
			).toBe(false)
	})

	it('deletes the account over HTTP, and says Apple access remains, when this deployment has no key', async () => {
		const { userId, cookie } = await appSignIn({ testEnv: await keyedEnv(), code: 'good-code' })
		const response = await exports.default.fetch(`${BASE}/api/v1/me`, {
			method: 'DELETE',
			headers: { cookie, origin: BASE },
		})
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({ ok: true, appleAccessRemains: true })
		expect(await db.select().from(account).where(eq(account.userId, userId))).toEqual([])
		expect(await db.select().from(appleTokens).where(eq(appleTokens.userId, userId))).toEqual([])
	})

	/** The website unlinks through Better Auth; the iPhone, iPad and Mac app through Hare's API. */
	const UNLINK = {
		website: (options: { testEnv: TestAuthEnv; cookie: string; accountId: string }) =>
			createAuth(options.testEnv).handler(
				new Request(`${BASE}/api/auth/unlink-account`, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						cookie: options.cookie,
						origin: BASE,
					},
					body: JSON.stringify({ accountId: options.accountId }),
				}),
			),
		app: (options: { testEnv: TestAuthEnv; cookie: string; accountId: string }) =>
			exports.default.fetch(`${BASE}/api/v1/me/linked-accounts/${options.accountId}`, {
				method: 'DELETE',
				headers: { cookie: options.cookie, origin: BASE },
			}),
	}

	it.each(
		(['website', 'app'] as const).flatMap((from) => [
			{ from, case: 'both end', revoke: [200, 200], left: [] },
			{ from, case: 'Apple refuses both', revoke: [400, 400], left: ['app', 'web'] },
			{ from, case: 'Apple refuses one', revoke: [200, 400], left: ['web'] },
		]),
	)(
		'keeps for account deletion what unlinking from the $from could not revoke: $case',
		async ({ from, revoke, left }) => {
			const testEnv = await keyedEnv()
			const { userId, cookie } = await appSignIn({ testEnv, code: 'good-code' })
			await db.insert(account).values({
				id: crypto.randomUUID(),
				accountId: crypto.randomUUID(),
				providerId: 'github',
				userId,
				createdAt: new Date(),
				updatedAt: new Date(),
			})
			const ofApple = and(eq(account.userId, userId), eq(account.providerId, 'apple'))
			const [linked] = await db
				.update(account)
				.set({ refreshToken: 'web-refresh' })
				.where(ofApple)
				.returning()
			const apple = await fakeApple({ jwk: {}, idToken: '', revoke: [...revoke] })
			try {
				// The deployed Worker reads its own env, which has no Apple key.
				const before = { ...env }
				Object.assign(env, testEnv)
				try {
					const response = await UNLINK[from]({ testEnv, cookie, accountId: linked!.id })
					expect(response.status).toBe(200)
					await vi.waitFor(async () => {
						const rows = await db.select().from(appleTokens).where(eq(appleTokens.userId, userId))
						expect(apple.calls.map((call) => call.form.token)).toEqual([
							'app-refresh',
							'web-refresh',
						])
						expect(rows.map((row) => row.client).sort()).toEqual(left)
					})
				} finally {
					Object.assign(env, before)
				}
			} finally {
				apple.restore()
			}
		},
	)

	it('never logs a token when the database refuses it', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		await env.DB.exec(
			"create trigger refuse_apple_token before update on apple_tokens begin select raise(abort, 'no'); end",
		)
		try {
			await appSignIn({ testEnv: await keyedEnv(), code: 'good-code' })
			const lines = logged.mock.calls.flat().map(String).join(' ')
			expect(lines).toContain('Could not keep the Apple token')
			expect(lines).not.toContain('app-refresh')
		} finally {
			await env.DB.exec('drop trigger refuse_apple_token')
			logged.mockRestore()
		}
	})
})
