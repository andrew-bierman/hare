import { describe, expect, it } from 'vitest'
import type { LanguageModel } from 'ai'
import {
	byokFallbackApplies,
	byokProviderOf,
	buildVendorModel,
	ByokError,
	DEFAULT_MINIMAX_BASE_URL,
	byokReasoningSettings,
	gatewayCustomProviderOf,
	resolveByokLeg,
	type ByokKeyState,
	vendorModelId,
} from '../src/byok'
import { byokApiStyle, byokProviderNameProblem, isByokVendor } from '@hare/definition'
import { buildAIOptions, resolveGatewayId } from '../src/gateway'

const ok = (apiKey: string): ByokKeyState => ({ status: 'ok', apiKey })
const lookupFor = (state: ByokKeyState) => async () => state

describe('byokProviderOf', () => {
	it('maps gateway authors to BYOK providers and nothing else', () => {
		expect(byokProviderOf('anthropic/test-claude')).toBe('anthropic')
		expect(byokProviderOf('openai/test-gpt')).toBe('openai')
		expect(byokProviderOf('google/test-gemini')).toBe('google')
		expect(byokProviderOf('minimax/MiniMax-M2.5')).toBe('minimax')
		expect(byokProviderOf('custom-minimax/MiniMax-M2.5')).toBe('minimax')
		expect(byokProviderOf('deepseek/test-model')).toBe('deepseek')
		expect(byokProviderOf('custom-myproxy/llama-3')).toBe('myproxy')
		expect(byokProviderOf('@cf/meta/llama')).toBeNull()
		expect(byokProviderOf('@hf/meta/llama')).toBeNull()
		expect(byokProviderOf('no-slash')).toBeNull()
	})
})

describe('resolveByokLeg', () => {
	it('returns credits for Workers AI and other models without consulting the store', async () => {
		let consulted = false
		const leg = await resolveByokLeg('@cf/meta/llama', async () => {
			consulted = true
			return { status: 'missing' }
		})
		expect(leg).toEqual({ kind: 'credits' })
		expect(consulted).toBe(false)
	})

	it('returns a byok leg with the decrypted key for a valid key', async () => {
		await expect(
			resolveByokLeg('anthropic/test-claude', lookupFor(ok('test-key'))),
		).resolves.toEqual({ kind: 'byok', provider: 'anthropic', apiKey: 'test-key' })
	})

	it('threads optional gatewayId and baseUrl onto the resolved leg', async () => {
		await expect(
			resolveByokLeg(
				'custom-minimax/MiniMax-M2.5',
				lookupFor({
					status: 'ok',
					apiKey: 'mm-key',
					gatewayId: 'tern',
					baseUrl: 'https://custom.minimax.example/v1',
				}),
			),
		).resolves.toEqual({
			kind: 'byok',
			provider: 'minimax',
			apiKey: 'mm-key',
			gatewayId: 'tern',
			baseUrl: 'https://custom.minimax.example/v1',
		})
	})

	it.each([
		['missing', { status: 'missing' }],
		['revoked', { status: 'revoked' }],
		['invalid', { status: 'invalid' }],
	] as const)('fails closed on %s instead of falling through to credits', async (_name, state) => {
		await expect(resolveByokLeg('openai/test-gpt', lookupFor(state))).rejects.toMatchObject({
			name: 'ByokError',
			provider: 'openai',
			status: state.status,
		})
	})

	it('fails closed on a custom provider with no base URL, whose key would go to OpenAI', async () => {
		const error = await resolveByokLeg('groq/some-model', lookupFor(ok('gsk-secret'))).catch(
			(e: unknown) => e,
		)
		expect(error).toMatchObject({ name: 'ByokError', provider: 'groq', status: 'no-base-url' })
		expect((error as Error).message).toMatch(/base URL/)
		expect((error as Error).message).not.toContain('gsk-secret')
	})

	it('names the provider and the remedy in the error, without leaking a key', async () => {
		const error = await resolveByokLeg(
			'google/test-gemini',
			lookupFor({ status: 'missing' }),
		).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ByokError)
		expect((error as Error).message).toMatch(/Google/)
		expect((error as Error).message).toMatch(/Settings/)
	})
})

describe('byokReasoningSettings', () => {
	it('sends a chosen level as the reasoning call option, and nothing for provider-default', () => {
		expect(byokReasoningSettings({ provider: 'anthropic', effort: 'provider-default' })).toEqual({})
		expect(byokReasoningSettings({ provider: 'openai', effort: 'provider-default' })).toEqual({})
		expect(byokReasoningSettings({ provider: 'anthropic', effort: 'none' })).toEqual({
			reasoning: 'none',
		})
		expect(byokReasoningSettings({ provider: 'google', effort: 'max' })).toEqual({
			reasoning: 'max',
		})
	})

	it('leaves the reasoning summary off an OpenAI leg that sends an effort', () => {
		expect(byokReasoningSettings({ provider: 'openai', effort: 'high' })).toEqual({
			reasoning: 'high',
			providerOptions: { openai: { reasoningSummary: null } },
		})
		expect(byokReasoningSettings({ provider: 'openai', effort: 'none' })).toEqual({
			reasoning: 'none',
		})
	})
})

describe('vendorModelId', () => {
	it('strips the provider prefix', () => {
		expect(vendorModelId('anthropic/test-claude')).toBe('test-claude')
		expect(vendorModelId('openai/test-gpt')).toBe('test-gpt')
		expect(vendorModelId('google/test-gemini')).toBe('test-gemini')
	})

	it('sends a customer gateway the rest of the id as written, slashes included', () => {
		expect(vendorModelId('openrouter/anthropic/claude-sonnet-4')).toBe('anthropic/claude-sonnet-4')
		expect(vendorModelId('litellm/bedrock/claude-3:0')).toBe('bedrock/claude-3:0')
		expect(byokProviderOf('openrouter/anthropic/claude-sonnet-4')).toBe('openrouter')
	})
})

describe('buildVendorModel', () => {
	it('builds a vendor model carrying the key, with the prefix stripped', () => {
		for (const [provider, id, expectedProvider] of [
			['anthropic', 'anthropic/test-claude', 'anthropic'],
			['openai', 'openai/test-gpt', 'openai'],
			['google', 'google/test-gemini', 'google'],
			['minimax', 'minimax/MiniMax-M2.5', 'openai'],
			['minimax', 'custom-minimax/MiniMax-M2.5', 'openai'],
		] as const) {
			const model = buildVendorModel({
				modelId: id,
				leg: { provider, apiKey: 'test-key' },
			}) as Exclude<LanguageModel, string>
			expect(model.modelId).toBe(id.slice(id.indexOf('/') + 1))
			expect(model.provider).toContain(expectedProvider)
		}
	})

	it('uses DEFAULT_MINIMAX_BASE_URL or custom baseUrl when building minimax', () => {
		const defaultModel = buildVendorModel({
			modelId: 'minimax/MiniMax-M2.5',
			leg: { provider: 'minimax', apiKey: 'test-key' },
		}) as unknown as {
			config: { url: (opts: { path: string }) => string }
		}
		expect(defaultModel.config.url({ path: '/chat/completions' })).toBe(
			`${DEFAULT_MINIMAX_BASE_URL}/chat/completions`,
		)
		const customModel = buildVendorModel({
			modelId: 'custom-minimax/MiniMax-M2.5',
			leg: { provider: 'minimax', apiKey: 'test-key', baseUrl: 'https://proxy.example/v1' },
		}) as unknown as {
			config: { url: (opts: { path: string }) => string }
		}
		expect(customModel.config.url({ path: '/chat/completions' })).toBe(
			'https://proxy.example/v1/chat/completions',
		)
	})

	it('supports arbitrary custom providers with OpenAI-compatible or Anthropic-compatible baseUrls', () => {
		const openaiCompat = buildVendorModel({
			modelId: 'my-custom/model-1',
			leg: { provider: 'my-custom', apiKey: 'custom-key', baseUrl: 'https://llm.example.com/v1' },
		}) as unknown as {
			provider: string
			modelId: string
			config: { url: (opts: { path: string }) => string }
		}
		expect(openaiCompat.modelId).toBe('model-1')
		expect(openaiCompat.provider).toContain('openai')
		expect(openaiCompat.config.url({ path: '/chat/completions' })).toBe(
			'https://llm.example.com/v1/chat/completions',
		)

		const anthropicCompat = buildVendorModel({
			modelId: 'custom-my-anthropic/claude-compat',
			leg: {
				provider: 'my-anthropic',
				apiKey: 'custom-key',
				baseUrl: 'https://llm.example.com/anthropic/v1',
			},
		}) as unknown as {
			provider: string
			modelId: string
		}
		expect(anthropicCompat.modelId).toBe('claude-compat')
		expect(anthropicCompat.provider).toContain('anthropic')
	})
})

describe('a Cloudflare AI Gateway leg', () => {
	const gateway = 'https://gateway.ai.cloudflare.com/v1/acct/gw'
	/** Sends one turn through the leg and returns the request the gateway got. */
	const send = async (options: {
		provider?: string
		modelId: string
		baseUrl: string
		apiKey: string | null
		gatewayToken?: string
	}) => {
		const requests: Array<{ url: string; headers: Headers; model: unknown }> = []
		const { modelId, provider = 'cfgateway', ...secrets } = options
		await buildVendorModel({
			modelId,
			leg: { provider, ...secrets },
			fetch: async (input, init) => {
				requests.push({
					url: String(input),
					headers: new Headers(init?.headers),
					model: JSON.parse(init?.body as string).model,
				})
				return Response.json({
					id: 'x',
					object: 'chat.completion',
					created: 0,
					model: 'm',
					choices: [
						{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } },
					],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				})
			},
		}).doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })
		return requests[0]
	}

	it('sends any provider’s model to the unified endpoint under its full name', async () => {
		for (const upstream of ['anthropic/some-model', 'workers-ai/@cf/meta/some-model'])
			// Even saved under a vendor's name, the unified endpoint takes chat completions.
			for (const provider of ['cfgateway', 'anthropic']) {
				const request = await send({
					provider,
					modelId: `${provider}/${upstream}`,
					baseUrl: `${gateway}/compat`,
					apiKey: null,
					gatewayToken: 'cf-token',
				})
				expect(request.url).toBe(`${gateway}/compat/chat/completions`)
				expect(request.model).toBe(upstream)
			}
	})

	it('sends the gateway token and the provider key each in its own header, and only those saved', async () => {
		const secrets = async (apiKey: string | null, gatewayToken?: string) => {
			const { headers } = await send({
				modelId: 'cfgateway/openai/some-model',
				baseUrl: `${gateway}/compat`,
				apiKey,
				gatewayToken,
			})
			return [headers.get('cf-aig-authorization'), headers.get('authorization')]
		}
		expect(await secrets(null, 'cf-token')).toEqual(['Bearer cf-token', null])
		expect(await secrets('sk-key')).toEqual([null, 'Bearer sk-key'])
		expect(await secrets('sk-key', 'cf-token')).toEqual(['Bearer cf-token', 'Bearer sk-key'])
	})

	it('keeps a key saved with the older /openai path working as it did', async () => {
		const request = await send({
			modelId: 'cfgateway/some-model',
			baseUrl: `${gateway}/openai`,
			apiKey: 'sk-key',
		})
		expect(request.url).toBe(`${gateway}/openai/chat/completions`)
		expect(request.model).toBe('some-model')
		expect(request.headers.get('authorization')).toBe('Bearer sk-key')
		expect(request.headers.get('cf-aig-authorization')).toBeNull()
	})
})

describe('byokApiStyle and provider names', () => {
	it('picks the API a provider’s endpoint speaks', () => {
		for (const [provider, baseUrl, style] of [
			['anthropic', null, 'anthropic'],
			['openai', 'https://gateway.ai.cloudflare.com/v1/a/g/openai', 'openai'],
			['google', null, 'google'],
			['minimax', null, 'openai-compatible'],
			['openrouter', 'https://openrouter.ai/api/v1', 'openai-compatible'],
			['litellm', 'https://litellm.acme.dev/v1', 'openai-compatible'],
			['cfgateway', 'https://gateway.ai.cloudflare.com/v1/a/g/openai', 'openai-compatible'],
			['cfgateway-2', 'https://gateway.ai.cloudflare.com/v1/a/g/anthropic/v1', 'anthropic'],
			['litellm-claude', 'https://litellm.acme.dev/anthropic', 'anthropic'],
			// A second Anthropic key under a name of the org's own.
			['anthropic-team-b', 'https://api.anthropic.com/v1', 'anthropic'],
			// Not fooled by a host that merely mentions the vendor.
			['proxy', 'https://anthropic.com.evil.example/v1', 'openai-compatible'],
			['proxy', 'not a url', 'openai-compatible'],
		] as const) {
			expect(byokApiStyle({ provider, baseUrl }), `${provider} ${baseUrl}`).toBe(style)
		}
	})

	it('accepts any name a model id can start with, and says why another cannot be saved', () => {
		for (const name of ['anthropic', 'openrouter', 'cfgateway-12', 'acme.proxy_1', '9router']) {
			expect(byokProviderNameProblem(name), name).toBeNull()
			expect(byokProviderOf(`${name}/some/model`), name).toBe(name)
		}
		expect(byokProviderNameProblem('')).toMatch(/Enter a provider name/)
		expect(byokProviderNameProblem('OpenRouter')).toMatch(/lowercase/)
		expect(byokProviderNameProblem('my gateway')).toMatch(/lowercase/)
		expect(byokProviderNameProblem('a'.repeat(65))).toMatch(/64 characters/)
		expect(byokProviderNameProblem('dynamic')).toMatch(/reserved/)
		expect(byokProviderNameProblem('custom-acme')).toMatch(/Save it as "acme"/)
		expect(isByokVendor('openai')).toBe(true)
		expect(isByokVendor('openai-eu')).toBe(false)
	})
})

describe('resolveGatewayId and buildAIOptions', () => {
	it('prefers overrideGatewayId (e.g. tern) over env.AI_GATEWAY_ID (hare)', () => {
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'hare' }, 'tern')).toBe('tern')
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'hare' }, null)).toBe('hare')
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'hare' }, '  ')).toBe('hare')
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'hare' }, 'default')).toBeUndefined()
		const opts = buildAIOptions({
			binding: {} as Ai,
			env: { AI_GATEWAY_ID: 'hare' },
			gatewayId: 'tern',
			requestTimeoutMs: 5000,
			metadata: {},
		})
		expect(opts.gateway?.id).toBe('tern')
	})
})

describe('gatewayCustomProviderOf', () => {
	const env = { AI_GATEWAY_MINIMAX_PROVIDER: 'minimax' }
	const leg = { provider: 'minimax', apiKey: 'k' }

	it('names the gateway custom provider for MiniMax on the org key', () => {
		expect(gatewayCustomProviderOf(leg, env)).toBe('custom-minimax')
		expect(gatewayCustomProviderOf(leg, { AI_GATEWAY_MINIMAX_PROVIDER: 'custom-minimax' })).toBe(
			'custom-minimax',
		)
	})

	it('has none when the deployment names no provider, or the leg is not MiniMax at its own endpoint', () => {
		expect(gatewayCustomProviderOf(leg, {})).toBeUndefined()
		expect(gatewayCustomProviderOf(leg, { AI_GATEWAY_MINIMAX_PROVIDER: ' ' })).toBeUndefined()
		expect(
			gatewayCustomProviderOf({ ...leg, baseUrl: 'https://api-us.minimax.io/v1' }, env),
		).toBeUndefined()
		expect(gatewayCustomProviderOf({ ...leg, apiKey: null }, env)).toBeUndefined()
		expect(gatewayCustomProviderOf({ provider: 'openai', apiKey: 'k' }, env)).toBeUndefined()
	})
})

describe('byokFallbackApplies', () => {
	const own = { provider: 'minimax', apiKey: 'k' }

	it('lets a credits chat model fall back, and an own-key one only to another own-key model', () => {
		expect(byokFallbackApplies({})).toBe(true)
		expect(byokFallbackApplies({ fallback: own })).toBe(true)
		expect(byokFallbackApplies({ primary: own, fallback: own })).toBe(true)
		expect(byokFallbackApplies({ primary: own })).toBe(false)
	})
})
