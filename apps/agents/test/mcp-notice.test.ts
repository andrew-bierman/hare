import { describe, expect, it } from 'vitest'
import { mcpUnavailableNote } from '../src/mcp-notice'

describe('mcpUnavailableNote', () => {
	it('returns null when no servers are unavailable', () => {
		expect(mcpUnavailableNote([])).toBeNull()
		expect(
			mcpUnavailableNote([
				{ name: 'github', state: 'ready' },
				{ name: 'linear', state: 'connecting' },
			]),
		).toBeNull()
	})

	it('formats failed, authenticating, and rejected servers and omits ready/connecting ones', () => {
		const note = mcpUnavailableNote([
			{ name: 'ready-one', state: 'ready' },
			{ name: 'connecting-one', state: 'connecting' },
			{ name: 'slack', state: 'failed', error: 'timeout' },
			{ name: 'plain-fail', state: 'failed' },
			{ name: 'notion', state: 'authenticating' },
			{ name: 'jira', state: 'rejected', error: 'forbidden' },
			{ name: 'plain-reject', state: 'rejected', error: null },
		])
		expect(note).toBe(
			[
				'## Connectors unavailable this turn',
				'These MCP servers are configured for this agent but their tools are not available right now. If the user asks for one, say it is configured but unavailable and why; do not say it does not exist or offer to add it.',
				'- slack: failed to connect (timeout)',
				'- plain-fail: failed to connect',
				'- notion: needs the user to sign in (Settings → Connectors)',
				'- jira: refused (forbidden)',
				'- plain-reject: refused',
			].join('\n'),
		)
	})

	it('sanitises multi-line errors, strips backticks and angle brackets, and truncates to 200 chars', () => {
		const longError = `  bad\n\t\`<script>\`\r\nerror  ${'x'.repeat(250)}`
		const note = mcpUnavailableNote([{ name: 'remote', state: 'failed', error: longError }])
		expect(note).not.toBeNull()
		const line = note!.split('\n').at(-1)!
		expect(line).not.toContain('`')
		expect(line).not.toContain('<')
		expect(line).not.toContain('>')
		const match = /^- remote: failed to connect \((.+)\)$/.exec(line)
		expect(match).not.toBeNull()
		expect(match![1]!.startsWith('bad script error ')).toBe(true)
		expect(match![1]!.length).toBe(200)
	})

	it('omits error parentheses when error sanitises to empty', () => {
		const note = mcpUnavailableNote([
			{ name: 'empty', state: 'failed', error: '  \n\t `<>\r\n  ' },
		])
		expect(note).toContain('- empty: failed to connect')
		expect(note).not.toContain('(')
	})

	it('caps the list at 20 servers and notes how many remain', () => {
		const servers = Array.from({ length: 23 }, (_, i) => ({
			name: `srv-${i + 1}`,
			state: 'failed',
		}))
		const note = mcpUnavailableNote(servers)!
		expect(note).toContain('- srv-20: failed to connect')
		expect(note).not.toContain('- srv-21:')
		expect(note.endsWith('and 3 more')).toBe(true)
	})
})
