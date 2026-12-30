import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	byokModel,
	buildAIOptions,
	compactGatewayMetadata,
	DEFAULT_GATEWAY_HEADERS,
	resolveGatewayId,
} from '../src/gateway'
import { reconcileLastHour } from '../src/reconcile'

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

describe('AI_GATEWAY_ID optional', () => {
	it('resolveGatewayId returns undefined when unset, blank, or default and trims when set', () => {
		expect(resolveGatewayId({ AI_GATEWAY_ID: undefined })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: '' })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: '   ' })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'default' })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: 'DEFAULT' })).toBeUndefined()
		expect(resolveGatewayId({ AI_GATEWAY_ID: ' hare ' })).toBe('hare')
	})

	it('buildAIOptions omits gateway when AI_GATEWAY_ID is unset and sets hygiene options when set', () => {
		const binding = {} as Ai
		const metadata = { org: 'org-1', agent: 'a-1', user: 'u-1', turn: null, env: 'test' }

		const withoutGateway = buildAIOptions({
			binding,
			env: { AI_GATEWAY_ID: undefined },
			requestTimeoutMs: 10_000,
			metadata,
			eventId: 'turn-1',
			maxAttempts: 1,
		})
		expect(withoutGateway).toEqual({ binding })
		expect('gateway' in withoutGateway).toBe(false)

		const withGateway = buildAIOptions({
			binding,
			env: { AI_GATEWAY_ID: 'hare' },
			requestTimeoutMs: 10_000,
			metadata,
			eventId: 'turn-1',
			maxAttempts: 1,
		})
		expect(withGateway).toEqual({
			binding,
			gateway: {
				id: 'hare',
				requestTimeoutMs: 10_000,
				metadata: { org: 'org-1', agent: 'a-1', user: 'u-1', env: 'test' },
				eventId: 'turn-1',
				retries: { maxAttempts: 1 },
			},
		})
		expect(DEFAULT_GATEWAY_HEADERS).toEqual({ 'cf-aig-collect-log-payload': 'false' })
		expect(compactGatewayMetadata({ a: 'x', b: null, c: undefined, d: 1, e: false })).toEqual({
			a: 'x',
			d: 1,
			e: false,
		})
	})

	it('reconcileLastHour succeeds without calling gateway when AI_GATEWAY_ID is unset', async () => {
		const result = await reconcileLastHour({ ...env, AI_GATEWAY_ID: undefined }, Date.now())
		expect(Array.isArray(result)).toBe(true)
	})
})

describe('BYOK gateway model', () => {
	it('builds a provider-native model with vendorKey request and zdr', () => {
		const { model, options } = byokModel({
			provider: 'anthropic',
			modelId: 'claude-sonnet-4-5',
			apiKey: 'sk-ant-test',
			zdr: true,
		})
		expect(model).toBeDefined()
		expect(options).toEqual({ vendorKey: 'request', gateway: { zdr: true } })
		const off = byokModel({ provider: 'openai', modelId: 'gpt-5', apiKey: 'sk-test', zdr: false })
		expect(off.options).toEqual({ vendorKey: 'request', gateway: { zdr: false } })
	})
})
