import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { createApi, type Principal } from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { beforeAll, describe, expect, it } from 'vitest'

const db = createDb(env.DB)
const BASE = 'https://hare.test'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function randomKek() {
	return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
}

/** Stands in for the provider: records what the key probe asked, and answers as told. */
function stubProvider(answer: () => Response) {
	const calls: Array<{ url: string; method: string; key: string | null; redirect: string }> = []
	const gatewayTokens: Array<string | undefined> = []
	const stub: NonNullable<Parameters<typeof createApi>[0]['fetch']> = async (url, init) => {
		const { headers } = init
		gatewayTokens.push(headers['cf-aig-authorization'])
		calls.push({
			url,
			method: init.method,
			key:
				headers['x-api-key'] ??
				headers['x-goog-api-key'] ??
				headers.authorization?.replace(/^Bearer /, '') ??
				null,
			redirect: init.redirect,
		})
		return answer()
	}
	return { calls, gatewayTokens, fetch: stub }
}

async function seedFixture() {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u_${id}`
	const orgId = `org_${id}`
	const now = new Date()
	await db.insert(user).values({
		id: userId,
		name: 'BYOK Test',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(organization).values({
		id: orgId,
		name: `BYOK Org ${id}`,
		slug: `byok-${id}`,
		createdAt: now,
	})
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: orgId,
		userId,
		role: 'owner',
		createdAt: now,
	})
	const principal: Principal = {
		user: { id: userId, name: 'BYOK Test', email: `${userId}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
	return { orgId, principal }
}

describe('BYOK provider-key HTTP routes', () => {
	it('publishes list/add/rotate/test/delete in OpenAPI', async () => {
		const res = await exports.default.fetch(`${BASE}/api/v1/openapi/json`)
		expect(res.status).toBe(200)
		const doc = await res.json<{
			paths: Record<string, Record<string, { operationId?: string }>>
		}>()
		const path = '/api/v1/orgs/{orgId}/provider-keys/{provider}'
		expect(doc.paths[path]?.put?.operationId).toBe('addOrgProviderKey')
		expect(doc.paths[path]?.delete?.operationId).toBe('deleteOrgProviderKey')
		expect(doc.paths[path]?.post?.operationId).toBeUndefined()
		expect(doc.paths['/api/v1/orgs/{orgId}/provider-keys']?.get?.operationId).toBe(
			'listOrgProviderKeys',
		)
		expect(doc.paths[`${path}/rotate`]?.post?.operationId).toBe('rotateOrgProviderKey')
		expect(doc.paths[`${path}/test`]?.post?.operationId).toBe('testOrgProviderKey')
		expect(doc.paths[`${path}/check`]?.post?.operationId).toBe('checkProviderConnection')
		expect(doc.paths[`${path}/models`]?.get?.operationId).toBe('listOrgProviderModels')
	})

	it('adds, lists, tests, rotates and deletes without leaking plaintext', async () => {
		const fx = await seedFixture()
		const probe = stubProvider(() => new Response('{"data":[]}'))
		const api = createApi({
			db,
			byokKek: randomKek(),
			principal: async () => fx.principal,
			fetch: probe.fetch,
		})
		const base = `${BASE}/api/v1/orgs/${fx.orgId}/provider-keys`
		const secret = 'sk-byok-secret-1234abcd'

		const add = await api.handle(
			new Request(`${base}/anthropic`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					apiKey: secret,
					gatewayId: 'tern',
					baseUrl: 'https://api.minimax.io/v1',
				}),
			}),
		)
		expect(add.status).toBe(200)
		const added = await add.json<{
			provider: string
			last4: string
			status: string
			gatewayId: string | null
			baseUrl: string | null
		}>()
		expect(added).toMatchObject({
			provider: 'anthropic',
			last4: 'abcd',
			status: 'active',
			gatewayId: 'tern',
			baseUrl: 'https://api.minimax.io/v1',
		})
		expect(JSON.stringify(added)).not.toContain(secret)

		const list = await api.handle(new Request(base))
		expect(list.status).toBe(200)
		const listed =
			await list.json<
				Array<{ provider: string; last4: string; gatewayId: string | null; baseUrl: string | null }>
			>()
		expect(listed).toHaveLength(1)
		expect(listed[0]).toMatchObject({
			provider: 'anthropic',
			last4: 'abcd',
			gatewayId: 'tern',
			baseUrl: 'https://api.minimax.io/v1',
		})
		expect(JSON.stringify(listed)).not.toContain(secret)

		const test = await api.handle(new Request(`${base}/anthropic/test`, { method: 'POST' }))
		expect(test.status).toBe(200)
		expect(await test.json()).toEqual({ ok: true })
		// The test asks the saved base URL's model list, with the key in the provider's own header.
		expect(probe.calls).toEqual([
			{ url: 'https://api.minimax.io/v1/models', method: 'GET', key: secret, redirect: 'manual' },
		])
		expect(
			(await (await api.handle(new Request(base))).json<Array<{ verifiedAt: string }>>())[0],
		).toMatchObject({ verifiedAt: expect.any(String) })

		const rotated = await api.handle(
			new Request(`${base}/anthropic/rotate`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ apiKey: 'sk-byok-rotated-9876wxyz' }),
			}),
		)
		expect(rotated.status).toBe(200)
		expect(await rotated.json()).toMatchObject({ provider: 'anthropic', last4: 'wxyz' })

		const deleted = await api.handle(new Request(`${base}/anthropic`, { method: 'DELETE' }))
		expect(deleted.status).toBe(200)
		expect(await deleted.json()).toEqual({ provider: 'anthropic', deleted: true })

		const after = await api.handle(new Request(base))
		expect(await after.json()).toEqual([])
	})

	it('reports a key the provider refuses as invalid and a gateway that does not answer as unreachable', async () => {
		const fx = await seedFixture()
		let answer: () => Response = () => new Response('{"error":"bad key"}', { status: 401 })
		const probe = stubProvider(() => answer())
		const api = createApi({
			db,
			byokKek: randomKek(),
			principal: async () => fx.principal,
			fetch: probe.fetch,
		})
		const base = `${BASE}/api/v1/orgs/${fx.orgId}/provider-keys`
		const secret = 'sk-or-v1-gateway-key-7777'
		const gateway = 'https://gateway.ai.cloudflare.com/v1/acct123/my-gateway/openai'
		const add = await api.handle(
			new Request(`${base}/mygateway`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ apiKey: secret, baseUrl: gateway }),
			}),
		)
		expect(add.status).toBe(200)
		const runTest = async () => {
			const res = await api.handle(new Request(`${base}/mygateway/test`, { method: 'POST' }))
			expect(res.status).toBe(200)
			const text = await res.text()
			expect(text).not.toContain(secret)
			return JSON.parse(text) as { ok: boolean; reason?: string; detail?: string }
		}

		expect(await runTest()).toEqual({
			ok: false,
			reason: 'invalid',
			detail: 'gateway.ai.cloudflare.com refused the key (HTTP 401).',
		})
		expect(probe.calls.at(-1)).toMatchObject({ url: `${gateway}/models`, key: secret })

		answer = () => {
			throw new TypeError('network down')
		}
		expect(await runTest()).toEqual({
			ok: false,
			reason: 'unreachable',
			detail: 'gateway.ai.cloudflare.com did not answer.',
		})

		answer = () => new Response('{"data":[]}')
		expect(await runTest()).toEqual({ ok: true })
	})

	it('checks a Cloudflare AI Gateway before saving it, then lists its models on the saved token', async () => {
		const fx = await seedFixture()
		const probe = stubProvider(() => Response.json({ data: [{ id: 'anthropic/some-model' }] }))
		const api = createApi({
			db,
			byokKek: randomKek(),
			principal: async () => fx.principal,
			fetch: probe.fetch,
		})
		const base = `${BASE}/api/v1/orgs/${fx.orgId}/provider-keys`
		const send = (path: string, method: string, body?: unknown) =>
			api.handle(
				new Request(`${base}${path}`, {
					method,
					...(body !== undefined && {
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body),
					}),
				}),
			)
		const gatewayToken = 'cf-gateway-token-4242'
		const unified = 'https://gateway.ai.cloudflare.com/v1/acct/gw/compat'
		const gateway = { apiKey: null, gatewayToken, gatewayId: null, baseUrl: unified }

		const check = await send('/cfgateway/check', 'POST', gateway)
		expect(await check.json()).toEqual({ ok: true })
		expect(await (await send('', 'GET')).json()).toEqual([])

		const added = await send('/cfgateway', 'PUT', gateway)
		expect(added.status).toBe(200)
		const text = await added.text()
		expect(text).not.toContain(gatewayToken)
		expect(JSON.parse(text)).toMatchObject({ last4: '4242', baseUrl: unified })

		expect(await (await send('/cfgateway/models', 'GET')).json()).toEqual({
			models: [{ id: 'cfgateway/anthropic/some-model', label: 'anthropic/some-model' }],
			detail: null,
		})
		expect(probe.calls.map((call) => [call.url, call.key])).toEqual([
			[`${unified}/models`, null],
			[`${unified}/models`, null],
		])
		expect(probe.gatewayTokens).toEqual([`Bearer ${gatewayToken}`, `Bearer ${gatewayToken}`])

		// A gateway token only makes sense with a gateway, and something must be given.
		for (const body of [
			{ gatewayToken, baseUrl: 'https://gw.example.com/v1' },
			{ baseUrl: unified },
		]) {
			for (const [path, method] of [
				['/cfgateway-2', 'PUT'],
				['/cfgateway-2/check', 'POST'],
				['/cfgateway/rotate', 'POST'],
			] as const)
				expect((await send(path, method, body)).status, `${method} ${path}`).toBe(400)
		}
		const missing = await (await send('/nope/models', 'GET')).json<{ models: unknown[] }>()
		expect(missing.models).toEqual([])
	})

	it('saves any number of providers and gateways under names of the org’s own', async () => {
		const fx = await seedFixture()
		const api = createApi({ db, byokKek: randomKek(), principal: async () => fx.principal })
		const base = `${BASE}/api/v1/orgs/${fx.orgId}/provider-keys`
		const put = (provider: string, body: Record<string, unknown>) =>
			api.handle(
				new Request(`${base}/${provider}`, {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ apiKey: `sk-${provider}-12345678`, ...body }),
				}),
			)
		const gateways = [
			'openai',
			'anthropic',
			'openai-eu',
			'openrouter',
			'litellm',
			'acme.proxy_1',
			...Array.from({ length: 12 }, (_, i) => `cfgateway-${i + 1}`),
		]
		for (const [i, provider] of gateways.entries()) {
			const res = await put(provider, {
				baseUrl: `https://gateway.ai.cloudflare.com/v1/acct/gw-${i}/openai`,
			})
			expect(res.status, provider).toBe(200)
		}
		const listed = await (await api.handle(new Request(base))).json<Array<{ provider: string }>>()
		expect(listed.map((k) => k.provider).sort()).toEqual([...gateways].sort())

		// A vendor needs no base URL; a provider of the org's own needs one, or a Hare-hosted gateway ID.
		expect((await put('google', {})).status).toBe(200)
		expect((await put('tern-routed', { gatewayId: 'tern' })).status).toBe(200)
		const noEndpoint = await put('nowhere', {})
		expect(noEndpoint.status).toBe(400)
		expect(JSON.stringify(await noEndpoint.json())).toContain('needs a base URL')
		// A name no model ID could start with is refused, with the reason.
		for (const [name, reason] of [
			['OpenRouter', 'lowercase'],
			['custom-acme', 'custom- prefix'],
			['dynamic', 'reserved'],
		] as const) {
			const res = await put(name, { baseUrl: 'https://gw.example.com/v1' })
			expect(res.status, name).toBe(400)
			expect(JSON.stringify(await res.json()), name).toContain(reason)
		}
	})

	it('rotates only a gateway token against the base URL already saved', async () => {
		const fx = await seedFixture()
		const api = createApi({ db, byokKek: randomKek(), principal: async () => fx.principal })
		const base = `${BASE}/api/v1/orgs/${fx.orgId}/provider-keys/cfgateway`
		const unified = 'https://gateway.ai.cloudflare.com/v1/acct/gw/compat'
		const call = (path: string, method: string, body: Record<string, unknown>) =>
			api.handle(
				new Request(`${base}${path}`, {
					method,
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				}),
			)
		expect(
			(await call('', 'PUT', { gatewayToken: 'cf-token-old-1111', baseUrl: unified })).status,
		).toBe(200)
		// The saved base URL is a Cloudflare AI Gateway, so a new token needs no base URL repeated.
		const rotated = await call('/rotate', 'POST', { gatewayToken: 'cf-token-new-2222' })
		expect(rotated.status).toBe(200)
		expect(await rotated.json()).toMatchObject({ last4: '2222', baseUrl: unified })
		// But moving the gateway token to a base URL that is not a gateway is still refused.
		const moved = await call('/rotate', 'POST', {
			gatewayToken: 'cf-token-new-3333',
			baseUrl: 'https://gw.example.com/v1',
		})
		expect(moved.status).toBe(400)
	})

	it('rotate on a missing key is 404 and test on a missing key reports missing', async () => {
		const fx = await seedFixture()
		const api = createApi({ db, byokKek: randomKek(), principal: async () => fx.principal })
		const base = `${BASE}/api/v1/orgs/${fx.orgId}/provider-keys`
		const rotate = await api.handle(
			new Request(`${base}/openai/rotate`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ apiKey: 'sk-openai-12345678' }),
			}),
		)
		expect(rotate.status).toBe(404)
		const test = await api.handle(new Request(`${base}/openai/test`, { method: 'POST' }))
		expect(test.status).toBe(200)
		expect(await test.json()).toEqual({ ok: false, reason: 'missing' })
	})
})
