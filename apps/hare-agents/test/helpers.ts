import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { CONNECT_AUDIENCE, type ConnectClaims, connectInstanceName } from '@hare/data/connect'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export const ORIGIN = 'https://hare.test'

let signingKey: Promise<{ kid: string; privateKey: CryptoKey }> | undefined

/** An Ed25519 key in the jwks table, stored the way the Better Auth jwt plugin stores it. */
function key() {
	signingKey ??= (async () => {
		await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
		const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const kid = crypto.randomUUID()
		await env.DB.prepare(
			'insert into jwks (id, public_key, private_key, created_at) values (?, ?, ?, ?)',
		)
			.bind(kid, JSON.stringify(await exportJWK(publicKey)), 'unused', Date.now())
			.run()
		return { kid, privateKey }
	})()
	return signingKey
}

export async function connectToken(
	overrides: Partial<ConnectClaims> & { iss?: string; aud?: string; exp?: number } = {},
	signWith?: CryptoKey,
) {
	const { kid, privateKey } = await key()
	const { iss = ORIGIN, aud = CONNECT_AUDIENCE, exp, ...claims } = overrides
	const jwt = new SignJWT({
		sub: 'user-1',
		oid: 'org-1',
		aid: 'agent-1',
		cls: 'hare-chat',
		do: connectInstanceName('agent-1', 'user-1'),
		...claims,
	})
		.setProtectedHeader({ alg: 'EdDSA', kid })
		.setIssuedAt()
		.setIssuer(iss)
		.setAudience(aud)
		.setExpirationTime(exp ?? '5m')
	return jwt.sign(signWith ?? privateKey)
}
