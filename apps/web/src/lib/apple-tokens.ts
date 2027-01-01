// Apple's side of an account: the refresh tokens that let Hare end its own access to an Apple Account.
// Apple asks for that when an account is deleted, and accepts a token only with the client id it was issued
// to: the bundle id for the native app, the Services ID for the website.
// https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple
import type { AppleToken, UnlinkedAccount } from '@hare/core'
import { type Db, describeError } from '@hare/data'
import { appleTokens } from '@hare/data/schema'
import { and, eq } from 'drizzle-orm'
import { decodeJwt } from 'jose'
import { createAppleClientSecret } from './apple-client-secret'
import type { AppleConfigEnv } from './apple-config'

export type AppleTokenEnv = AppleConfigEnv & { APPLE_APP_BUNDLE_IDENTIFIER?: string }

const APPLE_ORIGIN = 'https://appleid.apple.com'
const TIMEOUT_MS = 5_000
const REVOKE_ATTEMPTS = 3
/** Before the second attempt; twice that before the third. */
const RETRY_DELAY_MS = 500

/** The credentials of one of Hare's two Apple clients, or undefined when this deployment lacks them. */
function clientCredentials(env: AppleTokenEnv, client: AppleToken['client']) {
	const clientId = (
		client === 'app' ? env.APPLE_APP_BUNDLE_IDENTIFIER : env.APPLE_CLIENT_ID
	)?.trim()
	if (!clientId) return undefined
	// A ready-made secret is signed for the website's client id only.
	const readyMade = client === 'web' ? env.APPLE_CLIENT_SECRET?.trim() : undefined
	if (readyMade) return { client_id: clientId, client_secret: readyMade }
	const teamId = env.APPLE_TEAM_ID?.trim()
	const keyId = env.APPLE_KEY_ID?.trim()
	const privateKey = env.APPLE_PRIVATE_KEY?.trim()
	if (!teamId || !keyId || !privateKey) return undefined
	return {
		client_id: clientId,
		client_secret: createAppleClientSecret({ clientId, teamId, keyId, privateKey }),
	}
}

const post = (path: string, form: Record<string, string>) =>
	fetch(`${APPLE_ORIGIN}${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(form),
		signal: AbortSignal.timeout(TIMEOUT_MS),
	})

/**
 * Exchanges the native app's single-use authorization code for a refresh token. Null when it cannot, or when
 * Apple says the code is another person's than `appleId`.
 */
export async function exchangeAppleAppCode(options: {
	env: AppleTokenEnv
	code: string
	appleId: string
}): Promise<string | null> {
	const credentials = clientCredentials(options.env, 'app')
	if (!credentials) return null
	const response = await post('/auth/token', {
		...credentials,
		grant_type: 'authorization_code',
		code: options.code,
	})
	if (!response.ok) {
		console.warn('Apple refused the app sign-in code', response.status)
		return null
	}
	const body = await response.json<{ refresh_token?: string; id_token?: string }>()
	if (!body.refresh_token || !body.id_token) return null
	return decodeJwt(body.id_token).sub === options.appleId ? body.refresh_token : null
}

/** One token, tried again when Apple is unreachable or failing, not when it refuses. */
async function revokeAppleToken(env: AppleTokenEnv, token: AppleToken): Promise<boolean> {
	const credentials = clientCredentials(env, token.client)
	if (!credentials) {
		console.warn(`No Apple credentials to revoke a token of the ${token.client} client`)
		return false
	}
	for (let attempt = 1; attempt <= REVOKE_ATTEMPTS; attempt++) {
		if (attempt > 1)
			await new Promise((resolve) => setTimeout(resolve, (attempt - 1) * RETRY_DELAY_MS))
		try {
			// Apple also answers 200 for a token that was already revoked.
			const response = await post('/auth/revoke', {
				...credentials,
				token: token.refreshToken,
				token_type_hint: 'refresh_token',
			})
			if (response.ok) return true
			console.warn('Apple did not revoke a token', response.status)
			if (response.status < 500 && response.status !== 429) return false
		} catch (error) {
			console.warn('Apple could not be reached to revoke a token', error)
		}
	}
	return false
}

/** Ends Hare's access to an Apple Account. True only when Apple confirmed every token; it never throws. */
export async function revokeAppleTokens(
	env: AppleTokenEnv,
	tokens: readonly AppleToken[],
): Promise<boolean> {
	const revoked = await Promise.all(
		tokens.map((token) =>
			revokeAppleToken(env, token).catch((error: unknown) => {
				console.error('Revoking an Apple token failed', error)
				return false
			}),
		),
	)
	return revoked.every(Boolean)
}

/** Without the values of a failed query, which would put a token in the log. */
export const logAppleFailure = (message: string, error: unknown) =>
	console.error(message, JSON.stringify(describeError(error)))

/** Ends Hare's access at Apple once the sign-in is unlinked. What is left is recorded for account deletion. */
export async function endUnlinkedAppleAccess(options: {
	db: Db
	env: AppleTokenEnv
	unlinked: UnlinkedAccount
}): Promise<void> {
	const { db, env, unlinked } = options
	const { userId, accountId: appleId, refreshToken } = unlinked
	try {
		const ofAppleId = and(eq(appleTokens.userId, userId), eq(appleTokens.appleId, appleId))
		// Before asking Apple, so that nothing is lost if this stops halfway.
		if (refreshToken)
			await db
				.insert(appleTokens)
				.values({ userId, appleId, client: 'web', refreshToken })
				.onConflictDoUpdate({
					target: [appleTokens.userId, appleTokens.appleId, appleTokens.client],
					set: { refreshToken, updatedAt: new Date() },
				})
		const rows = await db.select().from(appleTokens).where(ofAppleId)
		// Linked before the app's sign-ins were recorded.
		if (rows.length === 0)
			await db.insert(appleTokens).values({ userId, appleId, client: 'app' }).onConflictDoNothing()
		for (const { client, refreshToken: token } of rows) {
			if (!token || !(await revokeAppleTokens(env, [{ client, refreshToken: token }]))) continue
			// Only that token: they may have linked it again meanwhile.
			await db
				.delete(appleTokens)
				.where(and(ofAppleId, eq(appleTokens.client, client), eq(appleTokens.refreshToken, token)))
		}
	} catch (error) {
		logAppleFailure('Could not revoke the Apple tokens of an unlinked sign-in', error)
		// It may not have been saved, so this is the last chance. Apple accepts a second request.
		if (refreshToken) await revokeAppleTokens(env, [{ client: 'web', refreshToken }])
	}
}
