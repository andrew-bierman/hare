import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb } from '@hare/data'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { clearJwksCache, verifyHareJwt } from '../src/lib/jwks.server'

const ISSUER = 'https://hare.test'
const AUDIENCE = 'https://hare.test/mcp'

async function insertKey(kid: string) {
	const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
	await env.DB.prepare(
		'insert into jwks (id, public_key, private_key, created_at) values (?, ?, ?, ?)',
	)
		.bind(kid, JSON.stringify(await exportJWK(pair.publicKey)), 'unused', Date.now())
		.run()
	return pair
}

async function signToken(kid: string, privateKey: CryptoKey, sub: string) {
	return new SignJWT({ sub })
		.setProtectedHeader({ alg: 'EdDSA', kid })
		.setIssuer(ISSUER)
		.setAudience(AUDIENCE)
		.setIssuedAt()
		.setExpirationTime('5m')
		.sign(privateKey)
}

function countingD1() {
	let jwksReads = 0
	const proxy = new Proxy(env.DB, {
		get(target, prop) {
			if (prop === 'prepare') {
				return (sql: string) => {
					if (sql.toLowerCase().includes('jwks')) jwksReads += 1
					return target.prepare(sql)
				}
			}
			const value: unknown = Reflect.get(target, prop)
			return typeof value === 'function'
				? (value as (...args: unknown[]) => unknown).bind(target)
				: value
		},
	})
	return { d1: proxy, reads: () => jwksReads }
}

describe('verifyHareJwt', () => {
	beforeAll(async () => {
		await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	})

	it('caches the JWKS per D1 client, refreshes on key rotation, and bounds unknown-kid reads', async () => {
		const firstKid = crypto.randomUUID()
		const first = await insertKey(firstKid)
		const firstToken = await signToken(firstKid, first.privateKey, 'user-rotation')
		const { d1, reads } = countingD1()
		const db = createDb(d1)
		clearJwksCache(db)

		const options = { issuer: ISSUER, audience: AUDIENCE, algorithms: ['EdDSA'] }
		const cold = await verifyHareJwt(db, firstToken, options)
		expect(cold.payload.sub).toBe('user-rotation')
		expect(reads()).toBe(1)

		const warm = await Promise.all(
			Array.from({ length: 6 }, () => verifyHareJwt(db, firstToken, options)),
		)
		expect(warm.every((result) => result.payload.sub === 'user-rotation')).toBe(true)
		expect(reads()).toBe(1)

		const rotatedKid = crypto.randomUUID()
		const rotated = await insertKey(rotatedKid)
		const rotatedToken = await signToken(rotatedKid, rotated.privateKey, 'user-rotated')
		const afterRotation = await verifyHareJwt(db, rotatedToken, options)
		expect(afterRotation.payload.sub).toBe('user-rotated')
		expect(reads()).toBe(2)

		const unknownKid = `unknown-${crypto.randomUUID()}`
		const unknown = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const unknownToken = await signToken(unknownKid, unknown.privateKey, 'user-unknown')
		await expect(verifyHareJwt(db, unknownToken, options)).rejects.toThrow()
		await expect(verifyHareJwt(db, unknownToken, options)).rejects.toThrow()
		expect(reads()).toBe(3)
	})
})
