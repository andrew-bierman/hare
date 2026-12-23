import { describe, expect, it } from 'vitest'
import { mcpConnectTimeoutEffective } from '../src/lib/format'

describe('mcp connect timeout effective label', () => {
	it('says turns do not wait when the timeout is zero', () => {
		expect(mcpConnectTimeoutEffective(0)).toBe(
			'Effective: 0 ms — turns start without waiting for MCP servers',
		)
	})

	it('shows the timeout in milliseconds and seconds when positive', () => {
		expect(mcpConnectTimeoutEffective(5_000)).toBe(
			'Effective: 5000 ms — turns wait up to 5 s for MCP servers to connect',
		)
		expect(mcpConnectTimeoutEffective(15_000)).toBe(
			'Effective: 15000 ms — turns wait up to 15 s for MCP servers to connect',
		)
	})

	it('asks for a value when the input is empty', () => {
		expect(mcpConnectTimeoutEffective(Number.NaN)).toBe(
			'Effective: enter a timeout (0–15,000 ms)',
		)
	})
})
