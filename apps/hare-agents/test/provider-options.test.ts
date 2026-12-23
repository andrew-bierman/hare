import { env } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import type { ModelProviderOptions } from '@hare/definition'
import { getAgentByName } from 'agents'
import { beforeAll, describe, expect, it } from 'vitest'
import { providerOptionsForLeg } from '../src/hare-chat'
import { ask, definition, seedAgent, seedOrg } from './helpers'
import { PRIMARY_DOWN, WHICH_MODEL } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const GATEWAY_MODELS = ['anthropic/test-claude', 'openai/test-gpt', 'google/test-gemini'] as const

beforeAll(async () => {
	await seedOrg()
	await env.DB.batch(
		GATEWAY_MODELS.map((id) =>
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

const allVendorOptions: ModelProviderOptions = {
	anthropic: { thinkingBudgetTokens: 4096 },
	openai: { parallelToolCalls: false, textVerbosity: 'high' },
	google: { thinkingBudget: 1024 },
}

describe('providerOptionsForLeg', () => {
	it('keeps only the vendor matching the model id and strips cloudflare and null fields', () => {
		expect(providerOptionsForLeg('anthropic/test-claude', allVendorOptions)).toEqual({
			anthropic: { thinkingBudgetTokens: 4096 },
		})
		expect(providerOptionsForLeg('openai/test-gpt', allVendorOptions)).toEqual({
			openai: { parallelToolCalls: false, textVerbosity: 'high' },
		})
		expect(providerOptionsForLeg('google/test-gemini', allVendorOptions)).toEqual({
			google: { thinkingBudget: 1024 },
		})

		expect(
			providerOptionsForLeg('openai/test-gpt', {
				anthropic: { thinkingBudgetTokens: null },
				openai: { parallelToolCalls: null, textVerbosity: 'medium' },
				google: { thinkingBudget: null },
			}),
		).toEqual({ openai: { textVerbosity: 'medium' } })

		expect(
			providerOptionsForLeg('@cf/meta/llama', {
				...allVendorOptions,
				cloudflare: { metadata: { org: 'spoofed' } },
			} as unknown as ModelProviderOptions),
		).toBeUndefined()
		expect(
			providerOptionsForLeg('anthropic/test-claude', {
				...allVendorOptions,
				cloudflare: { metadata: { org: 'spoofed' } },
			} as unknown as ModelProviderOptions),
		).toEqual({ anthropic: { thinkingBudgetTokens: 4096 } })

		expect(
			providerOptionsForLeg('google/test-gemini', {
				anthropic: { thinkingBudgetTokens: null },
				openai: { parallelToolCalls: null, textVerbosity: null },
				google: { thinkingBudget: null },
			}),
		).toBeUndefined()
		expect(providerOptionsForLeg('unknown/model', allVendorOptions)).toBeUndefined()
	})
})

describe('providerOptions per leg', () => {
	it('sends only the primary leg vendor options to the provider call', async () => {
		const agentId = await seedAgent(
			definition({
				model: {
					id: 'anthropic/test-claude',
					fallbackId: 'openai/test-gpt',
					providerOptions: allVendorOptions,
				},
			}),
		)
		const stub = await agent(agentId)
		expect(await ask(agentId, WHICH_MODEL)).toBe('model:anthropic/test-claude')
		const streamCalls = (await stub.providerOptionCallsForTest()).filter(
			(call) => call.call === 'stream',
		)
		expect(streamCalls).toEqual([
			{
				modelId: 'anthropic/test-claude',
				call: 'stream',
				providerOptions: { anthropic: { thinkingBudgetTokens: 4096 } },
			},
		])
	})

	it('sends only the fallback leg vendor options, omitting mismatched and null fields', async () => {
		const options: ModelProviderOptions = {
			anthropic: { thinkingBudgetTokens: 2048 },
			openai: { parallelToolCalls: null, textVerbosity: 'low' },
			google: { thinkingBudget: 512 },
		}
		const agentId = await seedAgent(
			definition({
				model: {
					id: 'anthropic/test-claude',
					fallbackId: 'openai/test-gpt',
					providerOptions: options,
				},
			}),
		)
		const stub = await agent(agentId)
		expect(await ask(agentId, PRIMARY_DOWN)).toBe('model:openai/test-gpt')
		const streamCalls = (await stub.providerOptionCallsForTest()).filter(
			(call) => call.call === 'stream',
		)
		expect(streamCalls).toEqual([
			{
				modelId: 'anthropic/test-claude',
				call: 'stream',
				providerOptions: { anthropic: { thinkingBudgetTokens: 2048 } },
			},
			{
				modelId: 'openai/test-gpt',
				call: 'stream',
				providerOptions: { openai: { textVerbosity: 'low' } },
			},
		])
	})
})
