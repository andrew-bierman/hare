// Server-only ES256 client-secret JWT for Sign in with Apple.
// Apple requires the web client secret to be a short-lived JWT signed with the team's .p8 key
// instead of a static string: https://developer.apple.com/documentation/signinwithapplerestapi/generate_and_validate_tokens
import { sign } from 'node:crypto'

/** Apple's token endpoint audience for Sign in with Apple client secrets. */
export const APPLE_CLIENT_SECRET_AUDIENCE = 'https://appleid.apple.com'

/** Apple allows client-secret JWTs to live at most six months; stay safely under the limit. */
export const APPLE_CLIENT_SECRET_TTL_SECONDS = 15_552_000 // 180 days

/** Accepts a raw PEM or the escaped one-line form commonly stored in `.dev.vars`. */
function normalizePrivateKey(privateKey: string): string {
	return privateKey
		.trim()
		.replace(/^(['"])([\s\S]*)\1$/, '$2')
		.replace(/\\n/g, '\n')
}

export type AppleClientSecretOptions = {
	/** The Services ID (client id) the JWT is issued for. */
	clientId: string
	/** Apple Developer team id (`iss`). */
	teamId: string
	/** Key id of the Sign in with Apple private key (`kid`). */
	keyId: string
	/** Contents of the `.p8` private key, PEM or escaped single-line PEM. */
	privateKey: string
	/** Optional current time in milliseconds (defaults to Date.now()). */
	now?: number
}

/** Builds the ES256 client-secret JWT used to exchange Apple authorization codes. */
export function createAppleClientSecret(options: AppleClientSecretOptions): string {
	const issuedAt = Math.floor((options.now ?? Date.now()) / 1000)
	const header = { alg: 'ES256', kid: options.keyId }
	const payload = {
		iss: options.teamId,
		iat: issuedAt,
		exp: issuedAt + APPLE_CLIENT_SECRET_TTL_SECONDS,
		aud: APPLE_CLIENT_SECRET_AUDIENCE,
		sub: options.clientId,
	}
	const encode = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString('base64url')
	const signingInput = `${encode(header)}.${encode(payload)}`
	const signature = sign('sha256', Buffer.from(signingInput), {
		key: normalizePrivateKey(options.privateKey),
		dsaEncoding: 'ieee-p1363',
	})
	return `${signingInput}.${signature.toString('base64url')}`
}
