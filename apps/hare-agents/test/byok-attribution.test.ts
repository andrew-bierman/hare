// Which credential a step is attributed to when the real vendor providers answer. The stub models in worker.ts
// stamp Hare's own model id on every reply; the vendor providers do not, so these turns run on the production
// model code with only the network faked.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import {
	call,
	connect,
	definition,
	ledgerOf,
	seedAgent,
	seedBillingOrg,
	sendChat,
	serveFakes,
	streamedText,
} from './helpers'
import type { HareChat as TestHareChat } from './worker'

const KEK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const OWN_GATEWAY = 'https://llm.example.test'
const REPLY = 'hi from the vendor'

const sse = (events: Array<{ event?: string; data: unknown }>) =>
	new Response(
		events
			.map(({ event, data }) => {
				const text = typeof data === 'string' ? data : JSON.stringify(data)
				return `${event ? `event: ${event}\n` : ''}data: ${text}\n\n`
			})
			.join(''),
		{ headers: { 'content-type': 'text/event-stream' } },
	)

/** Anthropic's streamed answer, as its API sends it: the model name has no provider prefix. */
const anthropicAnswer = () =>
	sse(
		[
			{
				type: 'message_start',
				message: {
					id: 'msg_1',
					type: 'message',
					role: 'assistant',
					model: 'test-claude',
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: 10, output_tokens: 1 },
				},
			},
			{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } },
			{ type: 'content_block_stop', index: 0 },
			{
				type: 'message_delta',
				delta: { stop_reason: 'end_turn', stop_sequence: null },
				usage: { output_tokens: 5 },
			},
			{ type: 'message_stop' },
		].map((data) => ({ event: data.type, data })),
	)

/** An OpenAI-compatible endpoint's streamed answer. */
const chatCompletionAnswer = () => {
	const chunk = (rest: Record<string, unknown>) => ({
		data: { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'llama', ...rest },
	})
	return sse([
		chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: REPLY } }] }),
		chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
		chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
		{ data: '[DONE]' },
	])
}

serveFakes([{ origin: OWN_GATEWAY, fetch: async () => chatCompletionAnswer() }])

/** Sends `hello` and returns the reply. The first turn loads the vendor SDKs, which outlasts `ask`'s wait. */
async function hello(agentId: string) {
	const { ws, frames } = await connect(agentId)
	const { request } = sendChat(ws, 'hello')
	await vi.waitFor(() => expect(frames.some((f) => f.id === request && f.done)).toBe(true), {
		timeout: 25_000,
	})
	const reply = await streamedText(frames, request)
	ws.close()
	return reply
}

/** An agent in a new org with its own key for `provider`, whose turns use the production model code. */
async function seedVendorAgent(options: {
	model: { id: string; fallbackId: string }
	provider: string
	baseUrl?: string
}) {
	const { model, provider, baseUrl } = options
	/** What each vendor request through AI Gateway was tagged with. */
	const gatewayMetadata: object[] = []
	const orgId = await seedBillingOrg({ balance: 1_000_000 })
	await addOrgProviderKey(createDb(env.DB), {
		organizationId: orgId,
		provider,
		plaintext: 'sk-own-key',
		kek: KEK,
		baseUrl,
	})
	const agentId = await seedAgent(definition({ model }), 'active', orgId)
	const stub = await getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)
	await runInDurableObject(stub, (instance) => {
		const production = Object.getPrototypeOf(Object.getPrototypeOf(instance)) as object
		Object.assign(instance, {
			createModel: Reflect.get(production, 'createModel'),
			getAIBinding: () => ({
				aiGatewayLogId: null,
				fetch: async (_url: string, init?: RequestInit) => {
					gatewayMetadata.push(
						JSON.parse(new Headers(init?.headers).get('cf-aig-metadata') ?? '{}') as object,
					)
					return anthropicAnswer()
				},
				run: async () => Response.json({ errors: [{ message: 'model is down' }] }, { status: 500 }),
			}),
		})
	})
	return { orgId, agentId, gatewayMetadata }
}

async function lastTurn(agentId: string) {
	const { ws } = await connect(agentId)
	const [turn] = await call<
		Array<{ answeredBy: string | null; fallback: boolean; costMicroUsd: number }>
	>(ws, 'getTurns', [1])
	ws.close()
	return turn
}

describe('attribution of steps on an own provider key', () => {
	it('should record a step the vendor answered through AI Gateway, and not call it a fallback', async () => {
		const id = 'anthropic/test-claude'
		const { orgId, agentId } = await seedVendorAgent({
			model: { id, fallbackId: '@cf/test/fallback' },
			provider: 'anthropic',
		})
		expect(await hello(agentId)).toBe(REPLY)

		const { charges, balance } = await ledgerOf(orgId)
		expect(charges).toEqual([
			expect.objectContaining({ meter: 'byok_fee', microUsd: 0, model: id, fallback: 0 }),
		])
		expect(balance).toBe(1_000_000)
		expect(await lastTurn(agentId)).toMatchObject({ answeredBy: id, fallback: false })
	})

	it('should not bill credits for a fallback that answered on the org’s own gateway', async () => {
		const fallbackId = 'mygateway/llama'
		const { orgId, agentId } = await seedVendorAgent({
			model: { id: '@cf/test/plain', fallbackId },
			provider: 'mygateway',
			baseUrl: `${OWN_GATEWAY}/v1`,
		})
		expect(await hello(agentId)).toBe(REPLY)

		const { charges, balance } = await ledgerOf(orgId)
		expect(charges).toEqual([
			expect.objectContaining({ meter: 'byok_fee', microUsd: 0, model: fallbackId, fallback: 1 }),
		])
		expect(balance).toBe(1_000_000)
		expect(await lastTurn(agentId)).toMatchObject({
			answeredBy: fallbackId,
			fallback: true,
			costMicroUsd: 0,
		})
	})

	it('should tag a fallback on the org’s own key as such, so reconcile leaves its cost out', async () => {
		const { orgId, agentId, gatewayMetadata } = await seedVendorAgent({
			model: { id: '@cf/test/plain', fallbackId: 'anthropic/test-claude' },
			provider: 'anthropic',
		})
		expect(await hello(agentId)).toBe(REPLY)
		expect(gatewayMetadata).toEqual([expect.objectContaining({ org: orgId, credential: 'byok' })])
	})
})
