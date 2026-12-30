import type { Activity, ActivityRun } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import {
	buildHomeAgentSummaries,
	countFailingTools,
	countRecentRunsByStatus,
	extractRecentRunTriggers,
	filterAndSortHomeAgents,
	filterRecentRuns,
	filterToolUse,
	mergeFailedRuns,
} from '../src/lib/home-dashboard'

const makeRun = (overrides: Partial<ActivityRun> = {}): ActivityRun => ({
	id: 'run-1',
	agentId: 'ag-1',
	agentName: 'Scout',
	trigger: 'chat',
	status: 'completed',
	model: 'anthropic/claude-sonnet-4-5',
	startedAt: 1_000,
	endedAt: 2_000,
	durationMs: 1_000,
	tokens: 500,
	toolCalls: 2,
	toolFailures: 0,
	...overrides,
})

describe('buildHomeAgentSummaries', () => {
	it('resolves model labels and max lastActivityMs across spend, topAgents, and liveRuns in one pass', () => {
		const summaries = buildHomeAgentSummaries({
			agents: [
				{ id: 'ag-1', name: 'Scout', modelId: 'anthropic/claude-sonnet-4-5' },
				{ id: 'ag-2', name: 'Digest', modelId: 'unknown/model' },
				{ id: 'ag-3', name: 'Idle', modelId: null },
			],
			models: [{ id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' }],
			lastActivityByAgent: { 'ag-1': 5_000, 'ag-2': 8_000 },
			topAgents: [{ agentId: 'ag-1', lastRunAt: 9_000 }],
			liveRuns: [
				{ agentId: 'ag-1', startedAt: 7_000 },
				{ agentId: 'ag-2', startedAt: 12_000 },
			],
		})

		expect(summaries).toEqual([
			{ id: 'ag-1', name: 'Scout', modelLabel: 'Claude Sonnet 4.5', lastActivityMs: 9_000 },
			{ id: 'ag-2', name: 'Digest', modelLabel: 'unknown/model', lastActivityMs: 12_000 },
			{ id: 'ag-3', name: 'Idle', modelLabel: 'No model', lastActivityMs: null },
		])
	})
})

describe('RecentRuns status and trigger filters', () => {
	const runs: ActivityRun[] = [
		makeRun({ id: 'r1', status: 'completed', trigger: 'chat' }),
		makeRun({ id: 'r2', status: 'error', trigger: 'webhook' }),
		makeRun({ id: 'r3', status: 'interrupted', trigger: 'schedule' }),
		makeRun({ id: 'r4', status: 'aborted', trigger: 'chat' }),
	]

	it('counts runs across status buckets accurately', () => {
		expect(countRecentRunsByStatus(runs)).toEqual({
			all: 4,
			completed: 1,
			failed: 2,
			stopped: 1,
		})
	})

	it('extracts distinct trigger kinds in first-seen order', () => {
		expect(extractRecentRunTriggers(runs)).toEqual(['chat', 'webhook', 'schedule'])
	})

	it('filters by status bucket and trigger independently and together', () => {
		expect(filterRecentRuns(runs, { status: 'all', trigger: 'all' })).toHaveLength(4)
		expect(filterRecentRuns(runs, { status: 'failed', trigger: 'all' }).map((r) => r.id)).toEqual([
			'r2',
			'r3',
		])
		expect(
			filterRecentRuns(runs, { status: 'failed', trigger: 'webhook' }).map((r) => r.id),
		).toEqual(['r2'])
		expect(filterRecentRuns(runs, { status: 'stopped', trigger: 'chat' }).map((r) => r.id)).toEqual(
			['r4'],
		)
	})
})

describe('mergeFailedRuns', () => {
	it('lists window failures newest first, once each, and keeps an older one from the latest runs', () => {
		const shared = makeRun({ id: 'shared', status: 'error', startedAt: 9_000 })
		const merged = mergeFailedRuns({
			recent: [
				makeRun({ id: 'ok', startedAt: 10_000 }),
				shared,
				makeRun({ id: 'stopped', status: 'aborted', startedAt: 8_000 }),
				makeRun({ id: 'before-window', status: 'interrupted', startedAt: 1_000 }),
			],
			failures: [shared, makeRun({ id: 'buried', status: 'error', startedAt: 5_000 })],
		})
		expect(merged.map((run) => run.id)).toEqual(['shared', 'buried', 'before-window'])
	})
})

describe('ToolUse failure triage helpers', () => {
	const tools: Activity['tools'] = [
		{ tool: 'read_file', server: null, calls: 5, failures: 0 },
		{ tool: 'search_issues', server: 'github', calls: 4, failures: 1 },
		{ tool: 'fetch_url', server: null, calls: 2, failures: 2 },
	]

	it('counts and filters failing tools cleanly', () => {
		expect(countFailingTools(tools)).toBe(2)
		expect(filterToolUse(tools, false)).toHaveLength(3)
		expect(filterToolUse(tools, true).map((t) => t.tool)).toEqual(['search_issues', 'fetch_url'])
	})
})

describe('filterAndSortHomeAgents', () => {
	const agents = [
		{ id: 'a1', name: 'Zeta', modelLabel: 'Claude', lastActivityMs: 2_000 },
		{ id: 'a2', name: 'Alpha', modelLabel: 'GPT-5', lastActivityMs: null },
		{ id: 'a3', name: 'Beta', modelLabel: 'Gemini Pro', lastActivityMs: 5_000 },
	]

	it('sorts by recent activity with nulls last or alphabetically by name', () => {
		expect(filterAndSortHomeAgents(agents, { query: '', sort: 'recent' }).map((a) => a.id)).toEqual(
			['a3', 'a1', 'a2'],
		)
		expect(filterAndSortHomeAgents(agents, { query: '', sort: 'name' }).map((a) => a.id)).toEqual([
			'a2',
			'a3',
			'a1',
		])
	})

	it('matches case-insensitively on agent name and model label', () => {
		expect(
			filterAndSortHomeAgents(agents, { query: 'gemini', sort: 'recent' }).map((a) => a.id),
		).toEqual(['a3'])
		expect(
			filterAndSortHomeAgents(agents, { query: 'ALP', sort: 'name' }).map((a) => a.id),
		).toEqual(['a2'])
	})
})
