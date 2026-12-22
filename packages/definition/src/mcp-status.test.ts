import { describe, expect, it } from 'vitest'
import { type McpServerStatus, mcpNeedsAction } from './mcp-status'

const status = (state: McpServerStatus['state']): McpServerStatus => ({
	name: 'pigeon',
	url: 'https://pigeon.example.com/mcp',
	state,
	authUrl: null,
	error: null,
})

describe('mcpNeedsAction', () => {
	it('asks the member to act only where acting can change the outcome', () => {
		// Signing in, retrying, and fixing a refused URL are all on the member.
		expect(mcpNeedsAction(status('authenticating'))).toBe(true)
		expect(mcpNeedsAction(status('failed'))).toBe(true)
		expect(mcpNeedsAction(status('rejected'))).toBe(true)
	})

	it('leaves servers that work, or are still working, out of the way', () => {
		expect(mcpNeedsAction(status('ready'))).toBe(false)
		expect(mcpNeedsAction(status('connecting'))).toBe(false)
		expect(mcpNeedsAction(status('discovering'))).toBe(false)
		expect(mcpNeedsAction(status('connected'))).toBe(false)
	})
})
