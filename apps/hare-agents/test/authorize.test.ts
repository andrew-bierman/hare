import { env, exports } from 'cloudflare:workers'
import { generateKeyPair } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import { authorize } from '../src/authorize'
import { connectToken, ORIGIN, seedOrg } from './helpers'

const NAME = 'agent-1.user-1'
const ROUTE = { className: 'HareChat', name: NAME }

const connect = (token: string | null, init: { name?: string; origin?: string } = {}) => {
	const url = new URL(`https://hare-agents.test/agents/hare-chat/${init.name ?? NAME}`)
	if (token) url.searchParams.set('hare_token', token)
	return exports.default.fetch(url, {
		headers: { Upgrade: 'websocket', Origin: init.origin ?? ORIGIN },
	})
}

describe('connect token', () => {
	// The token's agent and its org, with user-1 a member: a token is refused once its user is not.
	beforeAll(async () => {
		await seedOrg()
		await env.DB.prepare(
			"insert or ignore into agents (id, organization_id, name, template_id) values ('agent-1', 'org-1', 'Agent', 'assistant')",
		).run()
	})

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
})
