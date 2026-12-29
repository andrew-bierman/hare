import { parseDefinition } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import {
	formatAsyncToolCompletion,
	isAsyncEligibleTool,
	resolveAsyncToolCall,
	toolDetachedConfig,
} from '../src/async-tools'
import { mcpToolRefusalReason } from '../src/mcp'
import { StepBoundaryFence } from '../src/workflows/step-turns'

describe('async tool calls (#706)', () => {
	it('builds detached config mirroring subAgentDetachedConfig', () => {
		const def = parseDefinition({
			name: 'Async Agent',
			model: { id: '@cf/test/plain' },
			instructions: 'Help.',
			tools: {
				async: {
					enabled: true,
					tools: ['web_fetch'],
					maxConcurrent: 3,
					defaultBudgetMs: 45_000,
					maxBudgetMs: 120_000,
				},
			},
		})
		expect(toolDetachedConfig(def, 'web_fetch')).toEqual({
			notify: true,
			maxBudgetMs: 45_000,
			noProgressBudgetMs: 45_000,
		})

		const clamped = parseDefinition({
			name: 'Clamped',
			model: { id: '@cf/test/plain' },
			instructions: 'Help.',
			tools: {
				async: {
					enabled: true,
					defaultBudgetMs: 200_000,
					maxBudgetMs: 60_000,
				},
			},
		})
		expect(toolDetachedConfig(clamped, 'execute').maxBudgetMs).toBe(60_000)
	})

	it('formats deterministic completion messages matching sub-agent style', () => {
		expect(
			formatAsyncToolCompletion(
				{ handleId: 'tool_1', toolName: 'web_fetch' },
				{ status: 'completed', summary: 'Fetched 42 rows' },
			),
		).toBe('Background tool "web_fetch" (run tool_1) finished:\n\nFetched 42 rows')

		expect(
			formatAsyncToolCompletion(
				{ handleId: 'tool_2', toolName: 'execute' },
				{ status: 'timed_out' },
			),
		).toBe(
			'Background tool "execute" (run tool_2) gave up after reaching its time budget and was stopped.',
		)

		expect(
			formatAsyncToolCompletion(
				{ handleId: 'tool_3', toolName: 'tool_github_search' },
				{ status: 'failed', error: '502 Bad Gateway' },
			),
		).toBe('Background tool "tool_github_search" (run tool_3) failed: 502 Bad Gateway')
	})

	it('enforces eligibility, allowlist, and _async overrides while stripping _async', () => {
		const def = parseDefinition({
			name: 'Async Agent',
			model: { id: '@cf/test/plain' },
			instructions: 'Help.',
			tools: {
				async: {
					enabled: true,
					tools: ['web_fetch'],
				},
			},
		})

		expect(isAsyncEligibleTool('execute')).toBe(true)
		expect(isAsyncEligibleTool('web_fetch')).toBe(true)
		expect(isAsyncEligibleTool('web_search')).toBe(true)
		expect(isAsyncEligibleTool('tool_github_issues')).toBe(true)
		expect(isAsyncEligibleTool('read_tool_output')).toBe(false)
		expect(isAsyncEligibleTool('search_history')).toBe(false)
		expect(isAsyncEligibleTool('list_reminders')).toBe(false)
		expect(isAsyncEligibleTool('save_skill')).toBe(false)

		// Allowlisted tool defaults to async, unless _async: false
		expect(
			resolveAsyncToolCall({ def, toolName: 'web_fetch', input: { url: 'https://example.com' } }),
		).toEqual({
			async: true,
			cleanInput: { url: 'https://example.com' },
		})
		expect(
			resolveAsyncToolCall({
				def,
				toolName: 'web_fetch',
				input: { url: 'https://example.com', _async: false },
			}),
		).toEqual({
			async: false,
			cleanInput: { url: 'https://example.com' },
		})

		// Non-allowlisted eligible tool opts in via _async: true and strips _async
		expect(
			resolveAsyncToolCall({
				def,
				toolName: 'execute',
				input: { code: 'return 1', _async: true },
			}),
		).toEqual({
			async: true,
			cleanInput: { code: 'return 1' },
		})

		// Local reads stay strictly synchronous even with _async: true
		expect(
			resolveAsyncToolCall({
				def,
				toolName: 'read_tool_output',
				input: { id: 'to_1', _async: true },
			}),
		).toEqual({
			async: false,
			cleanInput: { id: 'to_1' },
		})
	})

	it('refuses MCP background runs when disabled or unauthenticated (#707)', () => {
		expect(mcpToolRefusalReason(undefined)).toBe('MCP server is not configured.')
		expect(
			mcpToolRefusalReason({
				name: 'github',
				url: 'https://mcp.example.com',
				state: 'ready',
				authUrl: null,
				error: null,
				disabled: true,
				authState: 'authenticated',
			}),
		).toBe('MCP server "github" is disabled.')
		expect(
			mcpToolRefusalReason({
				name: 'github',
				url: 'https://mcp.example.com',
				state: 'ready',
				authUrl: null,
				error: null,
				authState: 'expired',
			}),
		).toBe('MCP server "github" requires authentication (expired).')
		expect(
			mcpToolRefusalReason({
				name: 'github',
				url: 'https://mcp.example.com',
				state: 'ready',
				authUrl: null,
				error: null,
				authState: 'authenticated',
			}),
		).toBeNull()
	})

	it('fences async completions behind active workflow step boundaries', async () => {
		const fence = new StepBoundaryFence()
		const events: string[] = []
		fence.enter('workflow:run-1:step-1')
		expect(fence.isFenced).toBe(true)

		const delivery = fence.runBehindFence(async () => {
			events.push('delivered')
		})
		await Promise.resolve()
		expect(events).toEqual([])

		fence.leave('workflow:run-1:step-1')
		await delivery
		expect(fence.isFenced).toBe(false)
		expect(events).toEqual(['delivered'])
	})
})
