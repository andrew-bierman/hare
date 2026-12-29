import { describe, expect, it, vi } from 'vitest'
import {
	answeredAsMiddleware,
	buildAIOptions,
	compactGatewayMetadata,
	DEFAULT_GATEWAY_HEADERS,
	resolveGatewayId,
} from '../src/gateway'

describe('gateway helpers', () => {
	it('compacts metadata by dropping null/undefined while keeping falsy scalars', () => {
		expect(
			compactGatewayMetadata({
				orgId: 'org_1',
				step: 0,
				fallback: false,
				empty: '',
				missing: undefined,
				cleared: null,
			}),
		).toEqual({
			orgId: 'org_1',
			step: 0,
			fallback: false,
			empty: '',
		})
		expect(DEFAULT_GATEWAY_HEADERS['cf-aig-collect-log-payload']).toBe('false')
	})

	it('resolves gateway id with trim, override priority, and default exclusion', () => {
		expect(resolveGatewayId({})).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: '   ' })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'Default' })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: ' hare-gw ' })).toBe('hare-gw')
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'env-gw' }, '  byok-gw  ')).toBe('byok-gw')
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'env-gw' }, 'default')).toBeUndefined()
	})

	it('builds createAI options with optional gateway, eventId, and maxAttempts', () => {
		const binding = {} as Ai
		expect(
			buildAIOptions({
				binding,
				env: { AI_GATEWAY_ID: 'default' },
				requestTimeoutMs: 10_000,
				metadata: { a: 1, b: null },
			}),
		).toEqual({ binding })

		expect(
			buildAIOptions({
				binding,
				env: { AI_GATEWAY_ID: 'hare-gw' },
				requestTimeoutMs: 15_000,
				metadata: { org: 'org_1', drop: undefined },
				eventId: 'evt_1',
				maxAttempts: 1,
			}),
		).toEqual({
			binding,
			gateway: {
				id: 'hare-gw',
				requestTimeoutMs: 15_000,
				metadata: { org: 'org_1' },
				eventId: 'evt_1',
				retries: { maxAttempts: 1 },
			},
		})
	})

	it('stamps answered model id onto generate and stream finish providerMetadata', async () => {
		const mw = answeredAsMiddleware('anthropic/claude-sonnet-4-5')
		const gen = await mw.wrapGenerate!({
			doGenerate: vi.fn().mockResolvedValue({
				text: 'ok',
				providerMetadata: { cloudflare: { cost: 10 }, custom: { keep: true } },
			}),
			doStream: vi.fn(),
			params: {} as never,
			model: {} as never,
		})
		expect(gen.providerMetadata).toEqual({
			cloudflare: { cost: 10, model: 'anthropic/claude-sonnet-4-5' },
			custom: { keep: true },
		})

		const streamed = await mw.wrapStream!({
			doGenerate: vi.fn(),
			doStream: vi.fn().mockResolvedValue({
				stream: new ReadableStream({
					start(c) {
						c.enqueue({ type: 'text-delta', id: 't1', delta: 'hi' })
						c.enqueue({
							type: 'finish',
							finishReason: { unified: 'stop', raw: undefined },
							usage: {} as never,
							providerMetadata: { cloudflare: { cached: true } },
						})
						c.close()
					},
				}),
			}),
			params: {} as never,
			model: {} as never,
		})
		const reader = streamed.stream.getReader()
		const parts: unknown[] = []
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			parts.push(value)
		}
		expect(parts).toHaveLength(2)
		expect((parts[1] as { providerMetadata: unknown }).providerMetadata).toEqual({
			cloudflare: { cached: true, model: 'anthropic/claude-sonnet-4-5' },
		})
	})
})
