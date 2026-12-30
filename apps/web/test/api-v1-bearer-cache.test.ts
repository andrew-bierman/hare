import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { jwks } from '@hare/data/auth-schema'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { clearApiV1JwksCache, requireBearer } from '../src/lib/api-v1.server'
import { apiAudience, NATIVE_CLIENT } from '../src/lib/auth'
import { auth, signUp } from './helpers'

describe('api-v1 bearer JWKS verifier cache', () => {
	beforeAll(async () => {
		await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	})

	it('coalesces concurrent cold JWKS reads, serves warm verifies from cache, and refreshes once on key rotation', async () => {
		const owner = await signUp('bearer-cache@example.com')
		const authContext = await auth.$context
		const baseURL = String(authContext.options.baseURL ?? authContext.baseURL)
		const issuer = authContext.baseURL
		const audience = apiAudience(baseURL)

		const key1 = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const kid1 = `kid-${crypto.randomUUID()}`
		await createDb(env.DB)
			.insert(jwks)
			.values({
				id: kid1,
				publicKey: JSON.stringify(await exportJWK(key1.publicKey)),
				privateKey: 'unused',
				createdAt: new Date(),
			})

		const signNativeToken = (kid: string, privateKey: CryptoKey) =>
			new SignJWT({ azp: NATIVE_CLIENT.clientId })
				.setProtectedHeader({ alg: 'EdDSA', kid })
				.setSubject(owner.user.id)
				.setIssuedAt()
				.setIssuer(issuer)
				.setAudience(audience)
				.setExpirationTime('5m')
				.sign(privateKey)

		const token1 = await signNativeToken(kid1, key1.privateKey)

		let jwksReads = 0
		const countingClient: D1Database = {
			prepare: (sql: string) => {
				if (sql.toLowerCase().includes('jwks')) jwksReads += 1
				return env.DB.prepare(sql)
			},
			batch: <T = unknown>(statements: D1PreparedStatement[]) => env.DB.batch<T>(statements),
			exec: (query: string) => env.DB.exec(query),
			withSession: (constraintOrBookmark?: D1SessionConstraint) =>
				env.DB.withSession(constraintOrBookmark),
			dump: () => env.DB.dump(),
		}
		const countingDb = createDb(countingClient)
		clearApiV1JwksCache(countingDb)

		const makeReq = (tok: string) =>
			new Request('https://hare.test/api/v1/me', {
				headers: { authorization: `Bearer ${tok}` },
			})

		// 5 concurrent verifications across separate Drizzle instances sharing the same D1 client coalesce to 1 JWKS query.
		const burst = await Promise.all(
			Array.from({ length: 5 }, () =>
				requireBearer({
					auth,
					db: createDb(countingClient),
					request: makeReq(token1),
				}),
			),
		)
		for (const caller of burst) expect(caller.id).toBe(owner.user.id)
		expect(jwksReads).toBe(1)

		// Warm verification performs 0 JWKS D1 reads.
		const warm = await requireBearer({ auth, db: countingDb, request: makeReq(token1) })
		expect(warm.id).toBe(owner.user.id)
		expect(jwksReads).toBe(1)

		// Key rotation in D1 triggers a single refresh on JWKSNoMatchingKey.
		const key2 = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const kid2 = `kid-${crypto.randomUUID()}`
		await createDb(env.DB)
			.insert(jwks)
			.values({
				id: kid2,
				publicKey: JSON.stringify(await exportJWK(key2.publicKey)),
				privateKey: 'unused',
				createdAt: new Date(),
			})
		const token2 = await signNativeToken(kid2, key2.privateKey)
		const rotatedCaller = await requireBearer({ auth, db: countingDb, request: makeReq(token2) })
		expect(rotatedCaller.id).toBe(owner.user.id)
		expect(jwksReads).toBe(2)

		// Unknown-kid flood refreshes at most once before cooldown blocks repeat D1 reads.
		const unknownKey = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const unknownToken = await signNativeToken('unknown-kid-flood', unknownKey.privateKey)
		await expect(
			requireBearer({ auth, db: countingDb, request: makeReq(unknownToken) }),
		).rejects.toThrow('invalid or expired')
		await expect(
			requireBearer({ auth, db: countingDb, request: makeReq(unknownToken) }),
		).rejects.toThrow('invalid or expired')
		expect(jwksReads).toBe(3)
	})
})
