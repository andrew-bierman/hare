import { env, exports } from 'cloudflare:workers'
import { CONNECT_AUDIENCE, connectInstanceName } from '@hare/data/connect'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { authorize, clearAuthorizeJwksCache } from '../src/authorize'
import { connectToken, ORIGIN, seedOrg } from './helpers'

const NAME = 'agent-1.user-1'
// The agent every token here names; user-1 is a member of its org.
beforeAll(async () => {
	await seedOrg()
	await env.DB.prepare(
		"insert into agents (id, organization_id, name, template_id) values ('agent-1', 'org-1', 'A', 'assistant')",
	).run()
})

const ROUTE = { className: 'HareChat', name: NAME }

const connect = (token: string | null, init: { name?: string; origin?: string } = {}) => {
	const url = new URL(`https://hare-agents.test/agents/hare-chat/${init.name ?? NAME}`)
	if (token) url.searchParams.set('hare_token', token)
	return exports.default.fetch(url, {
		headers: { Upgrade: 'websocket', Origin: init.origin ?? ORIGIN },
	})
}

describe('connect token', () => {
	it('connects with a valid token', async () => {
		const res = await connect(await connectToken())
		expect(res.status).toBe(101)
		res.webSocket?.accept()
		res.webSocket?.close()
	})

	it.each([
		['missing', async () => null],
		['expired', () => connectToken({ exp: Math.floor(Date.now() / 1000) - 60 })],
		['for another instance', () => connectToken({ do: 'agent-1.someone-else' })],
		['for another class', () => connectToken({ cls: 'hare-voice' as never })],
		['for another audience', () => connectToken({ aud: 'https://hare.test' })],
		['from another issuer', () => connectToken({ iss: 'https://evil.test' })],
		[
			'signed by an unknown key',
			async () => connectToken({}, (await generateKeyPair('EdDSA', { crv: 'Ed25519' })).privateKey),
		],
		['not a JWT', async () => 'garbage'],
	])('refuses a token that is %s', async (_, token) => {
		expect((await connect(await token())).status).toBe(403)
	})

	it.each([
		['an agent that was deleted', { aid: 'agent-gone', do: 'agent-gone.user-1' }],
		['someone who is not a member', { sub: 'user-gone', do: 'agent-1.user-gone' }],
	])('refuses a valid token for %s', async (_, claims) => {
		expect((await connect(await connectToken(claims), { name: claims.do })).status).toBe(403)
	})

	it('refuses a valid token from another origin', async () => {
		expect((await connect(await connectToken(), { origin: 'https://evil.test' })).status).toBe(403)
	})

	it('refuses plain HTTP requests without a token', async () => {
		const res = await exports.default.fetch(`https://hare-agents.test/agents/hare-chat/${NAME}`)
		expect(res.status).toBe(403)
	})

	it('drops client-sent x-hare-* headers and sets identity from the token', async () => {
		const token = await connectToken()
		const request = new Request(
			`https://hare-agents.test/agents/hare-chat/${NAME}?hare_token=${token}`,
			{
				headers: { 'x-hare-user': 'spoofed', 'x-hare-org': 'spoofed', 'x-hare-admin': '1' },
			},
		)
		const forwarded = await authorize(request, ROUTE, env)
		expect(forwarded).toBeInstanceOf(Request)
		const headers = (forwarded as Request).headers
		expect(headers.get('x-hare-user')).toBe('user-1')
		expect(headers.get('x-hare-org')).toBe('org-1')
		expect(headers.get('x-hare-agent')).toBe('agent-1')
		expect(headers.has('x-hare-admin')).toBe(false)
	})

	it('reads the JWKS from D1 once, serves warm verifies from cache, and refreshes once on key rotation', async () => {
		const initialToken = await connectToken()
		let jwksReads = 0
		const countingDb = new Proxy(env.DB, {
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
		clearAuthorizeJwksCache(countingDb)
		const countingEnv = { ...env, DB: countingDb }

		const makeReq = (tok: string) =>
			new Request(`https://hare-agents.test/agents/hare-chat/${NAME}?hare_token=${tok}`)

		const cold = await authorize(makeReq(initialToken), ROUTE, countingEnv)
		expect(cold).toBeInstanceOf(Request)
		expect(jwksReads).toBe(1)

		// Later verifications hit 0 D1 queries.
		const warm = await Promise.all(
			Array.from({ length: 6 }, () => authorize(makeReq(initialToken), ROUTE, countingEnv)),
		)
		for (const res of warm) expect(res).toBeInstanceOf(Request)
		expect(jwksReads).toBe(1)

		// Rotate key in D1 without clearing the isolate cache: authorize refreshes once on JWKSNoMatchingKey.
		const rotated = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const rotatedKid = crypto.randomUUID()
		await env.DB.prepare(
			'insert into jwks (id, public_key, private_key, created_at) values (?, ?, ?, ?)',
		)
			.bind(rotatedKid, JSON.stringify(await exportJWK(rotated.publicKey)), 'unused', Date.now())
			.run()
		const rotatedToken = await new SignJWT({
			sub: 'user-1',
			oid: 'org-1',
			aid: 'agent-1',
			cls: 'hare-chat',
			do: connectInstanceName('agent-1', 'user-1'),
		})
			.setProtectedHeader({ alg: 'EdDSA', kid: rotatedKid })
			.setIssuedAt()
			.setIssuer(ORIGIN)
			.setAudience(CONNECT_AUDIENCE)
			.setExpirationTime('5m')
			.sign(rotated.privateKey)

		const afterRotation = await authorize(makeReq(rotatedToken), ROUTE, countingEnv)
		expect(afterRotation).toBeInstanceOf(Request)
		expect(jwksReads).toBe(2)

		// Forged unknown-kid tokens trigger at most 1 refresh before cooldown blocks repeat D1 hits.
		const unknown = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const unknownToken = await new SignJWT({
			sub: 'user-1',
			oid: 'org-1',
			aid: 'agent-1',
			cls: 'hare-chat',
			do: connectInstanceName('agent-1', 'user-1'),
		})
			.setProtectedHeader({ alg: 'EdDSA', kid: 'unknown-kid-flood' })
			.setIssuedAt()
			.setIssuer(ORIGIN)
			.setAudience(CONNECT_AUDIENCE)
			.setExpirationTime('5m')
			.sign(unknown.privateKey)

		const denied1 = await authorize(makeReq(unknownToken), ROUTE, countingEnv)
		const denied2 = await authorize(makeReq(unknownToken), ROUTE, countingEnv)
		expect((denied1 as Response).status).toBe(403)
		expect((denied2 as Response).status).toBe(403)
		expect(jwksReads).toBe(3)
	})
})
