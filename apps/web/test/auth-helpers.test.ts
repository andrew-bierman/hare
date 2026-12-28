import { describe, expect, it } from 'vitest'
import { apiAudience, INVITE_COOKIE, isLaunched, mcpAudience } from '../src/lib/auth'

describe('auth helpers', () => {
	it('derives the API and MCP audiences from the deployment base URL', () => {
		expect(apiAudience('https://hare.test')).toBe('https://hare.test/api/v1')
		expect(mcpAudience('https://hare.test')).toBe('https://hare.test/mcp')
		expect(mcpAudience('https://hare.test/')).toBe('https://hare.test//mcp')
	})

	it('uses a stable invite cookie name', () => {
		expect(INVITE_COOKIE).toBe('hare_invite')
	})

	it('only treats a trimmed true flag as launched', () => {
		expect(isLaunched({ HARE_LAUNCHED: 'true' })).toBe(true)
		expect(isLaunched({ HARE_LAUNCHED: ' true ' })).toBe(true)
		expect(isLaunched({ HARE_LAUNCHED: 'TRUE' })).toBe(false)
		expect(isLaunched({ HARE_LAUNCHED: 'false' })).toBe(false)
		expect(isLaunched({})).toBe(false)
	})
})
