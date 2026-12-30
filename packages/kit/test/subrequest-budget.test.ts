import { describe, expect, it } from 'vitest'
import {
	createSubrequestBudget,
	DEFAULT_SUBREQUEST_LIMIT,
	DEFAULT_SUBREQUEST_RESERVE,
	MAX_SUBREQUEST_LIMIT,
	parseSubrequestBudgetConfig,
	SubrequestBudgetError,
	toolSubrequestCost,
} from '../src/subrequest-budget'

describe('SubrequestBudget', () => {
	it('tracks regular consumption and stops before dipping into reserved headroom', () => {
		const budget = createSubrequestBudget({ limit: 10, reserve: 3 })
		expect(budget.available()).toBe(7)
		expect(budget.remainingTotal()).toBe(10)
		expect(budget.isExhausted()).toBe(false)

		budget.consume({ cost: 2, kind: 'web_search', label: 'web_search' })
		budget.consume({ cost: 2, kind: 'web_fetch', label: 'web_fetch' })
		budget.consume({ cost: 3, kind: 'browser', label: 'browser' })

		expect(budget.used).toBe(7)
		expect(budget.available()).toBe(0)
		expect(budget.remainingTotal()).toBe(3)
		expect(budget.isExhausted()).toBe(true)

		// Regular calls are refused without mutating `used`, protecting the 3 reserved slots.
		expect(() => budget.consume({ cost: 1, kind: 'mcp', label: 'tool_crm_list' })).toThrow(
			SubrequestBudgetError,
		)
		expect(budget.used).toBe(7)

		// Finalizing calls with `allowReserve: true` can draw from the reserved pool.
		const finalStep = budget.consume({
			cost: 1,
			kind: 'llm',
			label: 'final-step',
			allowReserve: true,
		})
		expect(finalStep.used).toBe(8)
		expect(finalStep.remainingTotal).toBe(2)
		expect(finalStep.byKind).toEqual({ web_search: 2, web_fetch: 2, browser: 3, llm: 1 })
	})

	it('refuses even reserved calls once the absolute limit is reached', () => {
		const budget = createSubrequestBudget({ limit: 4, reserve: 2 })
		budget.consume({ cost: 2, kind: 'web_search' })
		budget.consume({ cost: 2, kind: 'llm', allowReserve: true })
		expect(budget.remainingTotal()).toBe(0)
		const denied = budget.tryConsume({ cost: 1, kind: 'llm', allowReserve: true })
		expect(denied.ok).toBe(false)
		if (!denied.ok) {
			expect(denied.error).toBeInstanceOf(SubrequestBudgetError)
			expect(denied.error.allowReserve).toBe(true)
			expect(denied.error.message).toContain('4/4 total subrequests used')
		}
	})

	it('wraps fetch and stops outbound requests before the network when exhausted', async () => {
		const budget = createSubrequestBudget({ limit: 3, reserve: 1 })
		let calls = 0
		const wrapped = budget.wrapFetch(
			async () => {
				calls += 1
				return new Response('ok')
			},
			{ kind: 'http', label: 'upstream' },
		)

		await wrapped('https://example.com/1')
		await wrapped('https://example.com/2')
		expect(calls).toBe(2)

		await expect(wrapped('https://example.com/3')).rejects.toThrow(SubrequestBudgetError)
		expect(calls).toBe(2)
	})
})

describe('parseSubrequestBudgetConfig & toolSubrequestCost', () => {
	it('falls back to safe defaults and clamps invalid env values', () => {
		expect(parseSubrequestBudgetConfig({})).toEqual({
			limit: DEFAULT_SUBREQUEST_LIMIT,
			reserve: DEFAULT_SUBREQUEST_RESERVE,
		})
		expect(
			parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: '30', HARE_SUBREQUEST_RESERVE: '5' }),
		).toEqual({ limit: 30, reserve: 5 })
		expect(
			parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: '5', HARE_SUBREQUEST_RESERVE: '20' }),
		).toEqual({ limit: 5, reserve: 4 })
	})

	it('bounds the default reserve by the limit and rejects values that are not whole numbers', () => {
		// The fallback reserve is bounded like an explicit one, so a lowered limit never reserves more than it has.
		expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: '5' })).toEqual({
			limit: 5,
			reserve: 4,
		})
		expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: '1' })).toEqual({
			limit: 1,
			reserve: 0,
		})
		expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: ' 42 ' })).toEqual({
			limit: 42,
			reserve: DEFAULT_SUBREQUEST_RESERVE,
		})
		expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: '50000' })).toEqual({
			limit: 50_000,
			reserve: DEFAULT_SUBREQUEST_RESERVE,
		})
		expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: '20000000' })).toEqual({
			limit: MAX_SUBREQUEST_LIMIT,
			reserve: DEFAULT_SUBREQUEST_RESERVE,
		})
		for (const raw of ['10abc', 'abc', '1e3', '-3', '0']) {
			expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_LIMIT: raw })).toEqual({
				limit: DEFAULT_SUBREQUEST_LIMIT,
				reserve: DEFAULT_SUBREQUEST_RESERVE,
			})
		}
		expect(parseSubrequestBudgetConfig({ HARE_SUBREQUEST_RESERVE: '2abc' })).toEqual({
			limit: DEFAULT_SUBREQUEST_LIMIT,
			reserve: DEFAULT_SUBREQUEST_RESERVE,
		})
	})

	it('lets one unconfigured turn make far more than the Free plan allows', () => {
		const budget = createSubrequestBudget(parseSubrequestBudgetConfig({}))
		// The reported turn: one `execute` call making 60 MCP tool calls, 2 subrequests each.
		for (let i = 0; i < 60; i++) budget.consume({ cost: 2, kind: 'mcp', label: 'tool_crm_list' })
		expect(budget.used).toBe(120)
	})

	it('assigns outbound costs to network tools and null to local DO tools', () => {
		expect(toolSubrequestCost({ toolName: 'web_search' })).toEqual({
			cost: 2,
			kind: 'web_search',
		})
		expect(toolSubrequestCost({ toolName: 'web_fetch' })).toEqual({ cost: 2, kind: 'web_fetch' })
		expect(toolSubrequestCost({ toolName: 'browser' })).toEqual({ cost: 3, kind: 'browser' })
		expect(toolSubrequestCost({ toolName: 'tool_github_issues', isMcp: true })).toEqual({
			cost: 2,
			kind: 'mcp',
		})
		expect(toolSubrequestCost({ toolName: 'delegate' })).toEqual({
			cost: 2,
			kind: 'sub_agent',
		})
		expect(toolSubrequestCost({ toolName: 'read_tool_output' })).toBeNull()
		expect(toolSubrequestCost({ toolName: 'search_history' })).toBeNull()
		expect(toolSubrequestCost({ toolName: 'save_skill' })).toBeNull()
		expect(toolSubrequestCost({ toolName: 'list_skills' })).toBeNull()
		expect(toolSubrequestCost({ toolName: 'tool_status' })).toBeNull()
		expect(toolSubrequestCost({ toolName: 'tool_cancel' })).toBeNull()
		expect(toolSubrequestCost({ toolName: 'tool_status', isMcp: true })).toEqual({
			cost: 2,
			kind: 'mcp',
		})
	})
})
