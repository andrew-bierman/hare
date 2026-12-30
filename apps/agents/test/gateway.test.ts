import { describe, expect, it, vi } from 'vitest'
import {
	answeredAsMiddleware,
	buildAIOptions,
	compactGatewayMetadata,
	customProviderFetch,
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

describe('customProviderFetch', () => {
	const URL_IN = 'https://api.minimax.io/v1/chat/completions'
	const init = { method: 'POST', headers: { authorization: 'Bearer org-key' }, body: '{}' }
	const setup = (answer: () => Promise<Response>) => {
		const bindingFetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(answer)
		const binding = { fetch: bindingFetch } as unknown as Ai
		const gateway = buildAIOptions({
			binding,
			env: { AI_GATEWAY_ID: 'hare-test' },
			requestTimeoutMs: 30_000,
			metadata: { orgId: 'org_1', credential: 'byok' },
			eventId: 'turn_1',
			maxAttempts: 1,
		}).gateway!
		const direct = vi.fn(async () => new Response('direct'))
		const onLogId = vi.fn()
		const send = customProviderFetch({
			binding,
			gateway,
			provider: 'custom-minimax',
			onLogId,
			direct: direct as unknown as typeof fetch,
		})
		return { bindingFetch, direct, onLogId, send }
	}
	const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

	it('sends the vendor request to the gateway custom provider, with the org key and the gateway options', async () => {
		const { bindingFetch, direct, onLogId, send } = setup(
			async () => new Response('{}', { headers: { 'cf-aig-log-id': 'log_1' } }),
		)
		const response = await send(URL_IN, init)
		expect(response.status).toBe(200)
		const [url, sent] = bindingFetch.mock.calls[0]!
		expect(url).toBe(
			'https://workers-binding.ai/ai-gateway/gateways/hare-test/custom-minimax/v1/chat/completions',
		)
		const headers = new Headers(sent?.headers)
		expect(headers.get('authorization')).toBe('Bearer org-key')
		expect(headers.get('cf-aig-collect-log-payload')).toBe('false')
		expect(JSON.parse(headers.get('cf-aig-metadata')!)).toEqual({
			orgId: 'org_1',
			credential: 'byok',
		})
		expect(headers.get('cf-aig-event-id')).toBe('turn_1')
		expect(headers.get('cf-aig-request-timeout')).toBe('30000')
		expect(headers.get('cf-aig-max-attempts')).toBe('1')
		expect(sent?.body).toBe('{}')
		expect(onLogId).toHaveBeenCalledWith('log_1')
		expect(direct).not.toHaveBeenCalled()
	})

	it('calls the provider directly when the binding cannot be reached', async () => {
		const error = quiet()
		const { direct, onLogId, send } = setup(async () => {
			throw new Error('binding down')
		})
		expect(await (await send(URL_IN, init)).text()).toBe('direct')
		expect(direct).toHaveBeenCalledWith(URL_IN, init)
		expect(onLogId).toHaveBeenCalledWith(undefined)
		error.mockRestore()
	})

	it('calls the provider directly when the gateway itself refuses the request', async () => {
		const error = quiet()
		const { direct, onLogId, send } = setup(async () =>
			Response.json(
				{ success: false, error: [{ code: 2001, message: 'no such provider' }] },
				{ status: 400 },
			),
		)
		expect(await (await send(URL_IN, init)).text()).toBe('direct')
		expect(direct).toHaveBeenCalledWith(URL_IN, init)
		expect(onLogId).toHaveBeenCalledWith(undefined)
		error.mockRestore()
	})

	it("returns the provider's own error as it is", async () => {
		const { direct, send } = setup(async () =>
			Response.json({ error: { message: 'insufficient balance' } }, { status: 402 }),
		)
		const response = await send(URL_IN, init)
		expect(response.status).toBe(402)
		expect(await response.json()).toEqual({ error: { message: 'insufficient balance' } })
		expect(direct).not.toHaveBeenCalled()
	})

	it('does not retry a call that was cancelled', async () => {
		const { direct, send } = setup(async () => {
			throw new Error('aborted')
		})
		const controller = new AbortController()
		controller.abort()
		await expect(send(URL_IN, { ...init, signal: controller.signal })).rejects.toThrow('aborted')
		expect(direct).not.toHaveBeenCalled()
	})
})

describe('answeredAsMiddleware log id', () => {
	const generate = (mw: ReturnType<typeof answeredAsMiddleware>, cloudflare: object) =>
		mw.wrapGenerate!({
			doGenerate: vi.fn().mockResolvedValue({ text: 'ok', providerMetadata: { cloudflare } }),
			doStream: vi.fn(),
			params: {} as never,
			model: {} as never,
		})

	it('reports the gateway log id of a leg whose client never sees the gateway', async () => {
		const gen = await generate(
			answeredAsMiddleware('minimax/M', () => 'log_9'),
			{},
		)
		expect(gen.providerMetadata).toEqual({ cloudflare: { model: 'minimax/M', logId: 'log_9' } })
	})

	it('keeps a log id the provider reported itself', async () => {
		const gen = await generate(
			answeredAsMiddleware('minimax/M', () => 'log_9'),
			{ logId: 'log_own' },
		)
		expect(gen.providerMetadata).toEqual({ cloudflare: { model: 'minimax/M', logId: 'log_own' } })
	})
})
