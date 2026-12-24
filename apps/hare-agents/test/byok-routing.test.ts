import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb, deleteOrgProviderKey, revokeOrgProviderKey } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { definition, seedAgent, seedOrg } from './helpers'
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
	for (const provider of ['anthropic', 'openai', 'google', 'minimax']) {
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

	it('fails closed on missing minimax key for custom-minimax models', async () => {
		await addKey('minimax', 'mm-revoked-key')
		await revokeOrgProviderKey(createDb(env.DB), { organizationId: ORG, provider: 'minimax' })
		const agentId = await byokAgent('custom-minimax/MiniMax-M2.5')
		const result = await (await agent(agentId)).productionTurnRequestForTest()
		expect(result.error).toMatch(/MiniMax/)
		expect(result.error).toMatch(/revoked/)
		expect(result.runs).toHaveLength(0)
	})
})
