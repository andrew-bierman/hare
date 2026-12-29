import { describe, expect, it } from 'vitest'
import { safeError, StepBoundaryFence, stepTurnKey } from '../src/workflows/step-turns'

const fakeEnv = {
	BYOK_KEK: 'secret-byok-kek-1234',
	WEBHOOK_KEK: 'secret-webhook-kek-5678',
	MCP_SECRET_KEK: 'secret-mcp-kek-9012',
	VAPID_PRIVATE_KEY: 'secret-vapid-key-3456',
} as unknown as Env

describe('workflow step-turns', () => {
	it('builds deterministic stepTurnKey from runId and stepId', () => {
		expect(stepTurnKey('run_1', 'step_a')).toBe('workflow:run_1:step_a')
	})

	it('strips stack traces, redacts secrets, and bounds length in safeError', () => {
		const err = new Error(
			`Failed using secret-byok-kek-1234 and secret-mcp-kek-9012\n    at foo (bar.ts:1:1)`,
		)
		const result = safeError(err, fakeEnv)
		expect(result).not.toContain('secret-byok-kek-1234')
		expect(result).not.toContain('secret-mcp-kek-9012')
		expect(result).not.toContain('at foo')
		expect(result).toContain('Failed using')

		const long = safeError('x'.repeat(1_000), fakeEnv)
		expect(long.length).toBe(500)
	})

	it('extracts readable messages from plain objects instead of [object Object]', () => {
		expect(safeError({ message: 'Upstream 502 with secret-webhook-kek-5678' }, fakeEnv)).toBe(
			'Upstream 502 with [REDACTED]',
		)
		expect(safeError({ code: 'ECONNRESET' }, fakeEnv)).toBe('{"code":"ECONNRESET"}')
		expect(safeError(null, fakeEnv)).toBe('Unknown error.')
	})

	it('releases StepBoundaryFence waiters only after all concurrent steps leave', async () => {
		const fence = new StepBoundaryFence()
		const log: string[] = []

		fence.enter('workflow:r1:s1')
		fence.enter('workflow:r1:s2')
		expect(fence.isFenced).toBe(true)

		const p = fence.runBehindFence(() => {
			log.push('flushed')
			return Promise.resolve()
		})
		await Promise.resolve()
		expect(log).toEqual([])

		fence.leave('workflow:r1:s1')
		await Promise.resolve()
		expect(fence.isFenced).toBe(true)
		expect(log).toEqual([])

		fence.leave('workflow:r1:s2')
		await p
		expect(fence.isFenced).toBe(false)
		expect(log).toEqual(['flushed'])
	})
})
