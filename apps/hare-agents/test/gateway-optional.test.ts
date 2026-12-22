import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildAIOptions, resolveGatewayId } from '../src/gateway'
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

	it('buildAIOptions omits gateway when AI_GATEWAY_ID is unset and includes it when set', () => {
		const binding = {} as Ai
		const metadata = { org: 'org-1', agent: 'a-1', user: 'u-1', turn: null, env: 'test' }

		const withoutGateway = buildAIOptions({
			binding,
			env: { AI_GATEWAY_ID: undefined },
			requestTimeoutMs: 10_000,
			metadata,
		})
		expect(withoutGateway).toEqual({ binding })
		expect('gateway' in withoutGateway).toBe(false)

		const withGateway = buildAIOptions({
			binding,
			env: { AI_GATEWAY_ID: 'hare' },
			requestTimeoutMs: 10_000,
			metadata,
		})
		expect(withGateway).toEqual({
			binding,
			gateway: { id: 'hare', requestTimeoutMs: 10_000, metadata },
		})
	})

	it('reconcileLastHour succeeds without calling gateway when AI_GATEWAY_ID is unset', async () => {
		const result = await reconcileLastHour({ ...env, AI_GATEWAY_ID: undefined }, Date.now())
		expect(Array.isArray(result)).toBe(true)
	})
})
