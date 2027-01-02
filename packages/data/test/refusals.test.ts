import { describe, expect, it } from 'vitest'
import {
	CONNECT_AUDIENCE,
	CONNECT_CLASSES,
	CONNECT_TOKEN_PARAM,
	CONNECT_TOKEN_TTL,
	connectInstanceName,
	readJwks,
} from '../src/connect'
import type { Db } from '../src/index'
import { REFUSALS, type RefusalCode, refusalFromMessage } from '../src/refusals'

describe('refusalFromMessage', () => {
	it('maps every canonical refusal message back to its RefusalCode', () => {
		const codes = Object.keys(REFUSALS) as RefusalCode[]
		expect(codes).toEqual([
			'account_closing',
			'org_suspended',
			'agent_suspended',
			'agent_archived',
			'no_balance',
			'org_cap',
			'agent_cap',
		])

		for (const code of codes) {
			expect(refusalFromMessage(REFUSALS[code])).toBe(code)
			expect(refusalFromMessage(`Turn refused: ${REFUSALS[code]} (retry later)`)).toBe(code)
		}
	})

	it('returns null for undefined, empty, or non-refusal error messages', () => {
		expect(refusalFromMessage(undefined)).toBeNull()
		expect(refusalFromMessage('')).toBeNull()
		expect(refusalFromMessage('Upstream 502 Bad Gateway')).toBeNull()
	})
})

describe('connect helpers', () => {
	it('exposes stable connect constants and member instance naming', () => {
		expect(CONNECT_AUDIENCE).toBe('hare-agents')
		expect(CONNECT_TOKEN_PARAM).toBe('hare_token')
		expect(CONNECT_TOKEN_TTL).toBe('5m')
		expect(CONNECT_CLASSES).toEqual({ 'hare-chat': 'HareChat' })
		expect(connectInstanceName('agent-1', 'user-2')).toBe('agent-1.user-2')
	})

	it('formats JWKS rows with EdDSA alg and kid from D1', async () => {
		const fakeDb = {
			select: () => ({
				from: async () => [
					{
						id: 'key-1',
						publicKey: JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'abc123' }),
					},
				],
			}),
		} as unknown as Db

		await expect(readJwks(fakeDb)).resolves.toEqual({
			keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'abc123', alg: 'EdDSA', kid: 'key-1' }],
		})
	})
})
