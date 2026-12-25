import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb, deleteOrgProviderKey, revokeOrgProviderKey } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
	ask,
	chargesOf,
	connect,
	definition,
	done,
	seedAgent,
	seedBillingOrg,
	seedOrg,
	sendChat,
} from './helpers'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const KEK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const ORG = 'org-1'

beforeAll(async () => {
	await seedOrg()
	await env.DB.batch(
		[
			'anthropic/test-claude',
			'openai/test-gpt',
			'google/test-gemini',
			'custom-minimax/MiniMax-M2.5',
		].map((id) =>
			env.DB.prepare(
				`insert or replace into model_catalog
					(id, kind, source, label, price, context_window, function_calling, efforts, fetched_at)
				values (?, 'chat', 'gateway', ?, ?, 128000, 1, ?, ?)`,
			).bind(
				id,
				id,
				JSON.stringify({ input: 100_000, cachedInput: 10_000, output: 400_000 }),
				JSON.stringify(['low', 'medium', 'high']),
				Date.now(),
			),
		),
	)
})

const addKey = (
	provider: string,
	plaintext: string,
	options?: { gatewayId?: string | null; baseUrl?: string | null },
) =>
	addOrgProviderKey(createDb(env.DB), {
		organizationId: ORG,
		provider,
		plaintext,
		kek: KEK,
		...options,
	})

// Keys are org-1 state shared with other test files; remove them so a BYOK key
// from one test never leaks into a credits-path test in another file.
afterEach(async () => {
	for (const provider of ['anthropic', 'openai', 'google', 'minimax', 'openrouter']) {
		await deleteOrgProviderKey(createDb(env.DB), { organizationId: ORG, provider }).catch(() => {})
	}
})

const byokAgent = (model: string, fallback = '@cf/test/fallback') =>
	seedAgent(definition({ model: { id: model, fallbackId: fallback } }))

describe('BYOK vendorKey request routing', () => {
	it('runs on credits when the org has no key for the provider', async () => {
		const agentId = await byokAgent('anthropic/test-claude')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.text).toBe('model:anthropic/test-claude')
		expect(result.runs[0]?.gateway?.metadata?.credential).toBe('credits')
	})

	it('fails closed when the key is revoked', async () => {
		await addKey('openai', 'sk-test-revoked')
		await revokeOrgProviderKey(createDb(env.DB), { organizationId: ORG, provider: 'openai' })
		const agentId = await byokAgent('openai/test-gpt')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.error).toMatch(/revoked/)
		expect(result.runs).toHaveLength(0)
	})

	it('fails closed when the stored key is invalid (undecryptable)', async () => {
		await addKey('google', 'AIza-test-invalid')
		await env.DB.prepare(
			`update org_provider_keys set ciphertext = ? where organization_id = ? and provider = ?`,
		)
			.bind('not-a-valid-ciphertext', ORG, 'google')
			.run()
		const agentId = await byokAgent('google/test-gemini')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.error).toMatch(/rejected by the provider/)
		expect(result.runs).toHaveLength(0)
	})

	it('sends the org key with vendorKey request and answers from the vendor model', async () => {
		await addKey('anthropic', 'sk-ant-test-key')
		const agentId = await byokAgent('anthropic/test-claude')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.text).toBe('model:anthropic/test-claude')
		const native = result.runs.filter((r) => r.url)
		expect(native).toHaveLength(1)
		expect(native[0]?.url).toContain('/anthropic/')
		// vendorKey: "request" forwards the vendor's own credential header unchanged.
		expect(native[0]?.headers?.['x-api-key']).toBe('sk-ant-test-key')
		// No Workers AI run() call: the turn never fell through to credits.
		expect(result.runs.filter((r) => !r.url)).toHaveLength(0)
	})

	it('uses the provider gatewayId override (e.g. tern) when configured', async () => {
		await addKey('anthropic', 'sk-ant-tern-key', { gatewayId: 'tern' })
		const agentId = await byokAgent('anthropic/test-claude')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.text).toBe('model:anthropic/test-claude')
		expect(result.runs[0]?.url).toContain('/tern/anthropic/')
	})

	it('sends the effort Settings shows on a BYOK leg, in the vendor request itself', async () => {
		await addKey('anthropic', 'sk-ant-effort-key')
		// `createAI` drops `ModelOptions.reasoningEffort` for a vendor model object, so the level has
		// to be in the vendor's own request: for this model, Anthropic's thinking budget.
		const budgets: number[] = []
		for (const reasoningEffort of ['low', 'high'] as const) {
			const agentId = await seedAgent(
				definition({
					model: { id: 'anthropic/test-claude', fallbackId: '@cf/test/fallback', reasoningEffort },
				}),
			)
			const stub = await agent(agentId)
			const result = await stub.productionTurnRequestForTest()
			expect(result.text).toBe('model:anthropic/test-claude')
			expect((await stub.getSettings()).agent?.effort).toBe(reasoningEffort)
			const body = JSON.parse(result.runs[0]?.body ?? '{}')
			expect(body.thinking?.type).toBe('enabled')
			budgets.push(body.thinking.budget_tokens)
		}
		expect(budgets[1]).toBeGreaterThan(budgets[0] as number)
	})

	it('sends no reasoning on a BYOK leg whose model lists no efforts', async () => {
		await addKey('anthropic', 'sk-ant-custom-effort')
		const custom = 'anthropic/claude-custom-unpriced'
		const agentId = await seedAgent(
			definition({ model: { id: custom, fallbackId: custom, reasoningEffort: 'high' } }),
		)
		const stub = await agent(agentId)
		const result = await stub.productionTurnRequestForTest()
		expect(result.runs).toHaveLength(1)
		expect((await stub.getSettings()).agent?.effort).toBe('provider-default')
		const body = JSON.parse(result.runs[0]?.body ?? '{}')
		expect(body).toHaveProperty('messages')
		expect(body).not.toHaveProperty('thinking')
		expect(body).not.toHaveProperty('output_config')
	})

	it('applies the request timeout itself on a leg that skips the gateway, and only there', async () => {
		await addKey('anthropic', 'sk-ant-direct', { baseUrl: 'https://proxy.example/v1' })
		const model = { fallbackId: '@cf/test/fallback', requestTimeoutMs: 12_000 }
		const direct = await seedAgent(definition({ model: { ...model, id: 'anthropic/test-claude' } }))
		await ask(direct, 'hello')
		expect(await (await agent(direct)).turnTimeoutForTest()).toEqual({ firstChunkMs: 12_000 })

		const gateway = await seedAgent(definition({ model: { ...model, id: '@cf/test/fallback' } }))
		await ask(gateway, 'hello')
		expect(await (await agent(gateway)).turnTimeoutForTest()).toBeNull()
	})

	it('fails closed on missing minimax key for custom-minimax models', async () => {
		await addKey('minimax', 'mm-revoked-key')
		await revokeOrgProviderKey(createDb(env.DB), { organizationId: ORG, provider: 'minimax' })
		const agentId = await byokAgent('custom-minimax/MiniMax-M2.5')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.error).toMatch(/MiniMax/)
		expect(result.error).toMatch(/revoked/)
		expect(result.runs).toHaveLength(0)
	})

	it('runs an unpriced custom model ID (absent from model_catalog) when the org has an active BYOK key and charges 0 byok_fee', async () => {
		await addKey('anthropic', 'sk-ant-custom-unpriced')
		const unpricedModel = 'anthropic/claude-custom-unpriced'
		const agentId = await byokAgent(unpricedModel, unpricedModel)
		const reply = await ask(agentId, 'hello')
		expect(reply).toBe('Hello from Hare.')

		const charges = await chargesOf(agentId)
		expect(charges).toHaveLength(1)
		expect(charges[0]).toMatchObject({
			meter: 'byok_fee',
			microUsd: 0,
			baseMicroUsd: 0,
			model: unpricedModel,
		})
	})

	it('runs a model of the org’s own gateway (base URL, no catalog price) and records an unpriced byok row', async () => {
		await addKey('openrouter', 'sk-or-v1-own-gateway', { baseUrl: 'https://openrouter.ai/api/v1' })
		// Neither leg is in model_catalog: the org's own gateway names and prices them.
		const model = 'openrouter/anthropic/claude-sonnet-4'
		const fallback = 'openrouter/meta-llama/llama-3.3-70b-instruct:free'
		const agentId = await byokAgent(model, fallback)
		expect(await ask(agentId, 'hello')).toBe('Hello from Hare.')

		const charges = await chargesOf(agentId)
		expect(charges).toHaveLength(1)
		expect(charges[0]).toMatchObject({
			meter: 'byok_fee',
			microUsd: 0,
			baseMicroUsd: 0,
			model,
		})
		const [row] = (
			await env.DB.prepare('select credential from ledger_entries where agent_id = ?')
				.bind(agentId)
				.all<{ credential: string }>()
		).results
		expect(row.credential).toBe('byok')
	})

	it('still refuses the org’s own gateway model once its key is gone', async () => {
		const agentId = await byokAgent('openrouter/anthropic/claude-sonnet-4')
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		const endIdx = await done(frames, request)
		ws.close()
		const errorFrame = frames.slice(0, endIdx + 1).find((f) => f.error)
		expect(String(errorFrame?.body ?? '')).toMatch(
			/has no catalog price and cannot run turns\. Save a provider key \(BYOK\) for openrouter /,
		)
		expect(await chargesOf(agentId)).toHaveLength(0)
	})

	it('does not bill a BYOK turn even when the catalog lists a price for its model', async () => {
		await addKey('anthropic', 'sk-ant-priced-own-key')
		// anthropic/test-claude is priced in model_catalog: on credits this turn would cost money.
		const agentId = await byokAgent('anthropic/test-claude')
		const balance = async () =>
			(
				await env.DB.prepare(
					'select balance_micro_usd as b from org_billing where organization_id = ?',
				)
					.bind(ORG)
					.first<{ b: number }>()
			)?.b
		const before = await balance()
		expect(await ask(agentId, 'hello')).toBe('Hello from Hare.')

		const charges = await chargesOf(agentId)
		expect(charges).toHaveLength(1)
		expect(charges[0]).toMatchObject({
			meter: 'byok_fee',
			microUsd: 0,
			baseMicroUsd: 0,
			model: 'anthropic/test-claude',
		})
		expect(await balance()).toBe(before)
	})

	it('bills the same priced model to credits once the org has no key for it', async () => {
		const agentId = await byokAgent('anthropic/test-claude')
		expect(await ask(agentId, 'hello')).toBe('Hello from Hare.')
		const charges = await chargesOf(agentId)
		expect(charges).toHaveLength(1)
		expect(charges[0].meter).toBe('tokens')
		expect(charges[0].microUsd).toBeLessThan(0)
	})

	it('runs a BYOK turn for an org with no credits and a zero spend cap, and deducts nothing', async () => {
		// No balance, an org cap of zero and an agent cap of zero: every credits turn would be refused.
		const orgId = await seedBillingOrg({ balance: 0, dailyCap: 0 })
		await addOrgProviderKey(createDb(env.DB), {
			organizationId: orgId,
			provider: 'openrouter',
			plaintext: 'sk-or-v1-no-credits',
			kek: KEK,
			baseUrl: 'https://openrouter.ai/api/v1',
		})
		const own = definition({
			model: {
				id: 'openrouter/anthropic/claude-sonnet-4',
				fallbackId: 'openrouter/anthropic/claude-sonnet-4',
			},
			limits: { dailyCapUsd: 0 },
		})
		const agentId = await seedAgent(own, 'active', orgId)
		expect(await ask(agentId, 'hello')).toBe('Hello from Hare.')
		expect(await ask(agentId, 'again')).toBe('Hello from Hare.')

		const charges = await chargesOf(agentId)
		expect(charges).toHaveLength(2)
		for (const entry of charges) {
			expect(entry).toMatchObject({ meter: 'byok_fee', microUsd: 0, baseMicroUsd: 0 })
		}
		const billing = await env.DB.prepare(
			'select balance_micro_usd as balance from org_billing where organization_id = ?',
		)
			.bind(orgId)
			.first<{ balance: number }>()
		expect(billing?.balance).toBe(0)

		// The same org's credits agent is still refused: only its own key is free of the gate.
		const credits = await seedAgent(definition(), 'active', orgId)
		const { ws, frames } = await connect(credits)
		const { request } = sendChat(ws, 'hello')
		const endIdx = await done(frames, request)
		ws.close()
		expect(frames.slice(0, endIdx + 1).some((f) => f.error)).toBe(true)
		expect(await chargesOf(credits)).toHaveLength(0)
	})

	it('routes any number of the org’s own gateways, each by its own name', async () => {
		const orgId = await seedBillingOrg({ balance: 0 })
		const names = ['cfgateway', 'cfgateway-2', 'openrouter', 'litellm', 'acme.proxy_1']
		for (const [i, name] of names.entries()) {
			await addOrgProviderKey(createDb(env.DB), {
				organizationId: orgId,
				provider: name,
				plaintext: `sk-own-gateway-${i}`,
				kek: KEK,
				baseUrl: `https://gateway.ai.cloudflare.com/v1/acct/gw-${i}/openai`,
			})
		}
		for (const name of names) {
			const model = `${name}/some/upstream-model`
			const agentId = await seedAgent(
				definition({ model: { id: model, fallbackId: model } }),
				'active',
				orgId,
			)
			expect(await ask(agentId, 'hello'), name).toBe('Hello from Hare.')
			expect(await chargesOf(agentId), name).toMatchObject([
				{ meter: 'byok_fee', microUsd: 0, baseMicroUsd: 0, model },
			])
		}
	})

	it('refuses an unpriced custom model ID when the org has no BYOK key for its provider', async () => {
		const agentId = await byokAgent('anthropic/claude-custom-unpriced')
		const { ws, frames } = await connect(agentId)
		const { request } = sendChat(ws, 'hello')
		const endIdx = await done(frames, request)
		ws.close()
		const errorFrame = frames.slice(0, endIdx + 1).find((f) => f.error)
		expect(String(errorFrame?.body ?? '')).toMatch(/has no catalog price/)
	})
})
