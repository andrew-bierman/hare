import type { Activity, ActivityRun } from '@hare/definition'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
	ActivityStats,
	AgentList,
	LiveRuns,
	RecentRuns,
	ToolUse,
	TopAgents,
	Triggers,
} from '../src/components/activity-cards'
import {
	type AgentListItem,
	areAgentListsEqual,
	buildActivityStats,
	formatElapsed,
	formatRecentRunDetail,
	formatTriggerDetail,
} from '../src/lib/activity'
import { getActiveSecondTickerListenerCount } from '../src/lib/tool-call-summary'

vi.mock('@tanstack/react-router', async () => {
	const { createElement } = await import('react')
	return {
		Link: ({
			to,
			params,
			className,
			children,
		}: {
			to: string
			params?: Record<string, string>
			className?: string
			children?: ReactNode
		}) =>
			createElement(
				'a',
				{
					href: params?.agentId ? to.replace('$agentId', params.agentId) : to,
					className,
				},
				children,
			),
	}
})

const INSTANT_MS = Date.parse('2026-01-02T03:04:05.000Z')
const INSTANT_ISO = '2026-01-02T03:04:05.000Z'
const INSTANT_UTC = '2026-01-02 03:04 UTC'

const sampleRun = (overrides: Partial<ActivityRun> = {}): ActivityRun => ({
	id: 'run-1',
	agentId: 'agent-1',
	agentName: 'Scout',
	trigger: 'chat',
	status: 'completed',
	model: 'default-model',
	startedAt: INSTANT_MS,
	endedAt: INSTANT_MS + 4_200,
	durationMs: 4_200,
	tokens: 1_500,
	toolCalls: 6,
	toolFailures: 0,
	...overrides,
})

describe('activity view-model helpers', () => {
	it('formats live elapsed durations across clock skew, seconds, minutes, and hours', () => {
		const since = 1_000_000_000_000
		expect(
			[-5_000, 0, 999, 4_200, 59_999, 60_000, 125_400, 4_320_000].map((offset) =>
				formatElapsed(since, since + offset),
			),
		).toEqual(['0s', '0s', '0s', '4s', '59s', '1m 0s', '2m 5s', '1h 12m'])
	})

	it('builds summary stat tiles for populated and empty activity totals', () => {
		const populated = buildActivityStats({
			runs: 12,
			completed: 9,
			failed: 1,
			stopped: 2,
			medianDurationMs: 4_200,
			inputTokens: 10_000,
			outputTokens: 2_400,
			toolCalls: 8,
			toolFailures: 2,
		})
		expect(populated).toEqual([
			{ label: 'Runs', value: '12', note: '2 stopped' },
			{ label: 'Success rate', value: '90%', note: '1 failed' },
			{ label: 'Median duration', value: '4.2s', note: 'Completed runs' },
			{ label: 'Tokens', value: '12.4K', note: '2.4K output' },
			{ label: 'Tool failures', value: '25%', note: 'of 8 calls' },
		])

		const empty = buildActivityStats({
			runs: 0,
			completed: 0,
			failed: 0,
			stopped: 0,
			medianDurationMs: null,
			inputTokens: 0,
			outputTokens: 0,
			toolCalls: 0,
			toolFailures: 0,
		})
		expect(empty).toEqual([
			{ label: 'Runs', value: '0', note: 'Finished' },
			{ label: 'Success rate', value: '—', note: '0 failed' },
			{ label: 'Median duration', value: '—', note: 'Completed runs' },
			{ label: 'Tokens', value: '0', note: '0 output' },
			{ label: 'Tool failures', value: '—', note: 'of 0 calls' },
		])
	})

	it('formats recent run and trigger detail lines cleanly', () => {
		expect(formatRecentRunDetail({ status: 'completed', trigger: 'chat', toolCalls: 6 })).toBe(
			'Completed · Chat · 6 tool calls',
		)
		expect(formatRecentRunDetail({ status: 'error', trigger: 'webhook', toolCalls: 0 })).toBe(
			'Failed · Webhook',
		)
		expect(formatRecentRunDetail({ status: 'aborted', trigger: 'schedule', toolCalls: 1 })).toBe(
			'Stopped · Schedule · 1 tool call',
		)

		expect(formatTriggerDetail({ kind: 'webhook', enabled: true, lastDelivery: 'accepted' })).toBe(
			'Webhook · Last delivery accepted',
		)
		expect(formatTriggerDetail({ kind: 'webhook', enabled: false, lastDelivery: 'rejected' })).toBe(
			'Webhook · Off · Last delivery rejected',
		)
		expect(formatTriggerDetail({ kind: 'schedule', enabled: null, lastDelivery: null })).toBe(
			'Schedule',
		)
	})

	it('compares AgentList arrays shallowly by item fields', () => {
		const a: AgentListItem[] = [
			{ id: 'a1', name: 'Scout', modelLabel: 'Fast', lastActivityMs: INSTANT_MS },
			{ id: 'a2', name: 'Writer', modelLabel: 'Pro', lastActivityMs: null },
		]
		const clone = a.map((item) => ({ ...item }))
		expect(areAgentListsEqual(a, a)).toBe(true)
		expect(areAgentListsEqual(a, clone)).toBe(true)
		expect(areAgentListsEqual(a, a.slice(0, 1))).toBe(false)
		expect(
			areAgentListsEqual(a, [
				{ id: 'a1', name: 'Scout', modelLabel: 'Fast', lastActivityMs: INSTANT_MS + 1_000 },
				{ id: 'a2', name: 'Writer', modelLabel: 'Pro', lastActivityMs: null },
			]),
		).toBe(false)
	})
})

describe('activity cards SSR and memoization', () => {
	it('wraps all exported activity cards in React.memo', () => {
		const memoType = Symbol.for('react.memo')
		for (const component of [
			LiveRuns,
			ActivityStats,
			RecentRuns,
			TopAgents,
			ToolUse,
			Triggers,
			AgentList,
		]) {
			expect(component.$$typeof).toBe(memoType)
		}
	})

	it('renders LiveRuns empty and active states without subscribing to the ticker during SSR', () => {
		const listenersBefore = getActiveSecondTickerListenerCount()

		const emptyHtml = renderToStaticMarkup(createElement(LiveRuns, { runs: [] }))
		expect(emptyHtml).toContain('aria-label="Running now"')
		expect(emptyHtml).toContain('Nothing is running. New runs show up here as they start.')
		expect(emptyHtml).not.toContain(' live')

		const activeHtml = renderToStaticMarkup(
			createElement(LiveRuns, {
				runs: [
					sampleRun({
						id: 'live-1',
						status: 'running',
						endedAt: null,
						durationMs: null,
						toolCalls: 2,
					}),
				],
			}),
		)
		expect(activeHtml).toContain('1 live')
		expect(activeHtml).toContain('href="/chat/agent-1"')
		expect(activeHtml).toContain('Scout')
		expect(activeHtml).toContain('Chat · <span title="default-model">default-model</span>')
		expect(activeHtml).toContain('2 tool calls')
		expect(getActiveSecondTickerListenerCount()).toBe(listenersBefore)
	})

	it('renders ActivityStats tiles with semantic definition list markup', () => {
		const totals: Activity['totals'] = {
			runs: 5,
			completed: 4,
			failed: 1,
			stopped: 0,
			medianDurationMs: 1_300,
			inputTokens: 900,
			outputTokens: 300,
			toolCalls: 4,
			toolFailures: 1,
		}
		const html = renderToStaticMarkup(createElement(ActivityStats, { totals }))
		expect(html).toContain('<dl ')
		expect(html).toContain('Runs')
		expect(html).toContain('Finished')
		expect(html).toContain('80%')
		expect(html).toContain('1.3s')
		expect(html).toContain('1.2K')
		expect(html).toContain('25%')
	})

	it('renders empty states for finished activity sections', () => {
		expect(
			renderToStaticMarkup(createElement(RecentRuns, { runs: [], failures: [], failedTotal: 0 })),
		).toContain('No finished runs yet.')
		expect(renderToStaticMarkup(createElement(TopAgents, { agents: [] }))).toContain(
			'No runs in this period.',
		)
		expect(renderToStaticMarkup(createElement(ToolUse, { tools: [] }))).toContain(
			'No tool calls in this period.',
		)
		expect(renderToStaticMarkup(createElement(Triggers, { triggers: [] }))).toContain(
			'No webhooks, and no schedule has run in this period.',
		)
	})

	it('offers the Failed filter with the window total when every latest run succeeded', () => {
		const html = renderToStaticMarkup(
			createElement(RecentRuns, {
				runs: [sampleRun()],
				failures: [sampleRun({ id: 'buried', status: 'error', trigger: 'schedule' })],
				failedTotal: 14,
			}),
		)
		expect(html).toContain('Latest (1)')
		expect(html).toContain('Failed (14)')
		expect(html).toContain('Schedule')
	})

	it('renders populated activity sections with deterministic UTC timestamps', () => {
		const listenersBefore = getActiveSecondTickerListenerCount()

		const recentHtml = renderToStaticMarkup(
			createElement(RecentRuns, {
				runs: [
					sampleRun(),
					sampleRun({
						id: 'run-2',
						status: 'error',
						trigger: 'webhook',
						durationMs: null,
						toolCalls: 0,
					}),
				],
				failures: [],
				failedTotal: 0,
			}),
		)
		expect(recentHtml).toContain('Completed · Chat · 6 tool calls')
		expect(recentHtml).toContain('4.2s')
		expect(recentHtml).toContain('Failed · Webhook')
		expect(recentHtml).toContain('—')
		expect(recentHtml).toContain(`dateTime="${INSTANT_ISO}"`)
		expect(recentHtml).toContain(`>${INSTANT_UTC}</time>`)

		const topAgentsHtml = renderToStaticMarkup(
			createElement(TopAgents, {
				agents: [
					{
						agentId: 'agent-1',
						agentName: 'Scout',
						runs: 5,
						failed: 1,
						tokens: 2_400,
						lastRunAt: INSTANT_MS,
					},
				],
			}),
		)
		expect(topAgentsHtml).toContain('5 runs')
		expect(topAgentsHtml).toContain('20% failed')
		expect(topAgentsHtml).toContain('text-destructive')
		expect(topAgentsHtml).toContain(INSTANT_UTC)

		const toolsHtml = renderToStaticMarkup(
			createElement(ToolUse, {
				tools: [
					{ tool: 'read_file', server: null, calls: 4, failures: 0 },
					{ tool: 'search_issues', server: 'github', calls: 4, failures: 1 },
				],
			}),
		)
		expect(toolsHtml).toContain('Built in')
		expect(toolsHtml).toContain('No failures')
		expect(toolsHtml).toContain('MCP · github')
		expect(toolsHtml).toContain('25% failed')

		const triggersHtml = renderToStaticMarkup(
			createElement(Triggers, {
				triggers: [
					{
						agentId: 'agent-1',
						agentName: 'Scout',
						kind: 'webhook',
						runs: 3,
						failed: 0,
						lastRunAt: INSTANT_MS,
						enabled: true,
						lastDelivery: 'accepted',
					},
					{
						agentId: 'agent-2',
						agentName: 'Digest',
						kind: 'schedule',
						runs: 0,
						failed: 0,
						lastRunAt: null,
						enabled: null,
						lastDelivery: null,
					},
				],
			}),
		)
		expect(triggersHtml).toContain('Webhook · Last delivery accepted')
		expect(triggersHtml).toContain('No runs')

		const agentsHtml = renderToStaticMarkup(
			createElement(AgentList, {
				agents: [
					{ id: 'agent-1', name: 'Scout', modelLabel: 'Fast', lastActivityMs: INSTANT_MS },
					{ id: 'agent-2', name: 'Idle', modelLabel: 'Standard', lastActivityMs: null },
				],
			}),
		)
		expect(agentsHtml).toContain('href="/chat/agent-1"')
		expect(agentsHtml).toContain(`>${INSTANT_UTC}</time>`)
		expect(agentsHtml).toContain('href="/chat/agent-2"')
		expect(agentsHtml).toContain('Standard')
		expect(getActiveSecondTickerListenerCount()).toBe(listenersBefore)
	})
})
