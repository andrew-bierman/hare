import { createSandboxTools } from '@cloudflare/think/tools/sandbox'
import { describe, expect, it, vi } from 'vitest'

describe('createSandboxTools upstream', () => {
	it('should still be a stub that registers no tools', () => {
		// When this fails, Think has shipped sandbox tools: revisit docs/revamp/07-sandbox-readiness.md.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		try {
			expect(createSandboxTools({}, { timeout: 1_000 })).toEqual({})
		} finally {
			warn.mockRestore()
		}
	})
})
