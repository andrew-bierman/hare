import { env, exports } from 'cloudflare:workers'
import { makeSignature } from 'better-auth/crypto'
import { expect } from 'vitest'
import { createAuth, NATIVE_CLIENT } from '../src/lib/auth'

export const auth = createAuth(env)
export const BASE = 'https://hare.test'

/** Creates a user through Better Auth (so the user hooks run), plus a signed session cookie. */
export async function signUp(email: string, extra: Record<string, unknown> = {}) {
	const ctx = await auth.$context
	const user = await ctx.internalAdapter.createUser(
		{
			email,
			name: email,
			emailVerified: true,
			...extra,
		},
		{ method: 'email-password' },
	)
	const session = await ctx.internalAdapter.createSession(user.id)
	const headers = new Headers({
		cookie: `${ctx.authCookies.sessionToken.name}=${session.token}.${await makeSignature(session.token, ctx.secret)}`,
	})
	return { user, session, headers }
}

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')

export async function pkce() {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
	const challenge = base64url(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
	)
	return { verifier, challenge }
}

export function authorizeURL(challenge: string, extra: Record<string, string> = {}) {
	return `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
		client_id: NATIVE_CLIENT.clientId,
		response_type: 'code',
		redirect_uri: NATIVE_CLIENT.redirectUri,
		scope: NATIVE_CLIENT.scopes.join(' '),
		state: 'state-1',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		...extra,
	})}`
}

export const tokenRequest = (body: Record<string, string>) =>
	exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ client_id: NATIVE_CLIENT.clientId, ...body }),
	})

/** The native app's sign-in, run against the Worker: authorize (signed in) → code → tokens. */
export async function nativeSignIn(headers: Headers) {
	const { verifier, challenge } = await pkce()
	const res = await exports.default.fetch(authorizeURL(challenge), { headers, redirect: 'manual' })
	const location = new URL(res.headers.get('location') ?? '')
	expect(`${location.protocol}//${location.host}${location.pathname}`).toBe(
		NATIVE_CLIENT.redirectUri,
	)
	expect(location.searchParams.get('state')).toBe('state-1')
	const code = location.searchParams.get('code') ?? ''
	const tokens = await tokenRequest({
		grant_type: 'authorization_code',
		code,
		redirect_uri: NATIVE_CLIENT.redirectUri,
		code_verifier: verifier,
		resource: `${BASE}/api/v1`,
	})
	expect(tokens.status).toBe(200)
	return tokens.json<{ access_token: string; refresh_token: string; expires_in: number }>()
}

export const api = (path: string, token?: string, init: RequestInit = {}) =>
	exports.default.fetch(`${BASE}/api/v1${path}`, {
		...init,
		headers: {
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...init.headers,
		},
	})
