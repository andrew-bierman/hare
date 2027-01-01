import type { WorkflowStepRunView } from '@hare/definition'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InlineWorkersEditor } from '../src/components/agent-settings/inline-workers-editor'
import { SettingsAttentionView } from '../src/components/agent-settings/settings-attention'
import { SubAgentDelegationSummary } from '../src/components/agent-settings/sub-agents-section'
import { ChatAttachmentPreviewView } from '../src/components/chat-attachment-preview-dialog'
import {
	WorkflowRunProgressBar,
	WorkflowStepOutputCard,
} from '../src/components/workflow-run-observability'
import { deriveFailedMcpServers } from '../src/lib/mcp-management'
import {
	type DelegatedAgentInfo,
	deriveSkippedSubAgents,
	filterWorkflowRuns,
	formatCompactDurationMs,
	inlineWorkerNameProblem,
	splitWorkerTools,
	summarizeDelegationFleet,
	summarizeInlineWorkerEffective,
	summarizeWorkflowRunSteps,
	uniqueInlineWorkerName,
} from '../src/lib/multi-agent-ux'

const step = (
	id: string,
	type: WorkflowStepRunView['type'],
	status: WorkflowStepRunView['status'],
): WorkflowStepRunView => ({
	id,
	type,
	status,
	text: null,
	output: null,
	error: null,
	costMicroUsd: 0,
	startedAt: null,
	endedAt: null,
})

describe('multi-agent delegation summary helpers', () => {
	it('formats millisecond budgets into concise durations', () => {
		expect(formatCompactDurationMs(0)).toBe('Off')
		expect(formatCompactDurationMs(undefined)).toBe('Off')
		expect(formatCompactDurationMs(300_000)).toBe('5m')
		expect(formatCompactDurationMs(3_600_000)).toBe('1h')
		expect(formatCompactDurationMs(5_400_000)).toBe('1h 30m')
	})

	it('summarizes paused targets, and missing targets', () => {
		const agentsById = new Map<string, DelegatedAgentInfo>([
			['a1', { id: 'a1', name: 'Researcher', status: 'active' }],
			['a2', { id: 'a2', name: 'Writer', status: 'suspended' }],
		])
		const summary = summarizeDelegationFleet({
			entries: [
				{ agentId: 'a1', mode: 'wait' },
				{ agentId: 'a2', mode: 'background' },
				{ agentId: 'a3', mode: 'background' },
			],
			agentsById,
			agentsLoaded: true,
			workerCount: 2,
		})
		expect(summary).toEqual({
			total: 3,
			max: 20,
			pausedCount: 1,
			missingCount: 1,
			workerCount: 2,
			maxWorkers: 20,
		})
	})
})

describe('workflow run observability helpers', () => {
	it('computes step progress percentages and status counts', () => {
		const progress = summarizeWorkflowRunSteps([
			step('draft', 'agent', 'completed'),
			step('approve', 'approval', 'waiting'),
			step('notify', 'agent', 'skipped'),
			step('send', 'agent', 'pending'),
		])
		expect(progress).toEqual({
			total: 4,
			completed: 1,
			running: 0,
			failed: 0,
			waitingApproval: 1,
			waitingOther: 0,
			pending: 1,
			skipped: 1,
			cancelled: 0,
			progressPct: 50,
		})
	})

	it('filters workflow runs by status and free-text query', () => {
		const runs = [
			{ runId: 'run_101', workflow: 'weekly-digest', status: 'completed' as const },
			{ runId: 'run_202', workflow: 'incident-triage', status: 'running' as const },
			{ runId: 'run_303', workflow: 'deploy-check', status: 'failed' as const },
		]
		expect(filterWorkflowRuns(runs, { status: 'completed' }).map((r) => r.runId)).toEqual([
			'run_101',
		])
		expect(filterWorkflowRuns(runs, { status: 'active' }).map((r) => r.runId)).toEqual(['run_202'])
		expect(
			filterWorkflowRuns(runs, { status: 'all', query: 'triage' }).map((r) => r.runId),
		).toEqual(['run_202'])
		expect(filterWorkflowRuns(runs, { status: 'all', query: '303' }).map((r) => r.runId)).toEqual([
			'run_303',
		])
	})
})

describe('Wave 2 multi-agent and artifact UI SSR markup', () => {
	it('renders SubAgentDelegationSummary with health warnings and budget badges', () => {
		const html = renderToStaticMarkup(
			createElement(SubAgentDelegationSummary, {
				summary: {
					total: 2,
					max: 20,
					pausedCount: 1,
					missingCount: 0,
					workerCount: 1,
					maxWorkers: 20,
				},
				maxConcurrent: 4,
				maxBudgetMs: 900_000,
			}),
		)
		expect(html).toContain('data-sub-agent-delegation-summary')
		expect(html).toContain('2 / 20 sub-agents · 1 / 20 workers')
		expect(html).toContain('1 paused')
		expect(html).toContain('Max 4 concurrent')
		expect(html).toContain('15m budget')
	})

	it('renders SubAgentDelegationSummary when only inline workers exist', () => {
		const html = renderToStaticMarkup(
			createElement(SubAgentDelegationSummary, {
				summary: {
					total: 0,
					max: 20,
					pausedCount: 0,
					missingCount: 0,
					workerCount: 2,
					maxWorkers: 20,
				},
				maxConcurrent: 3,
			}),
		)
		expect(html).toContain('data-sub-agent-delegation-summary')
		expect(html).toContain('2 / 20 workers')
		expect(html).toContain('Max 3 concurrent')
	})

	it('renders WorkflowRunProgressBar and WorkflowStepOutputCard through ArtifactPreview', () => {
		const progressHtml = renderToStaticMarkup(
			createElement(WorkflowRunProgressBar, {
				steps: [step('draft', 'agent', 'completed'), step('approve', 'approval', 'waiting')],
			}),
		)
		expect(progressHtml).toContain('1 of 2 steps complete (50%)')
		expect(progressHtml).toContain('1 awaiting approval')
		expect(progressHtml).toContain('aria-valuenow="50"')

		const outputHtml = renderToStaticMarkup(
			createElement(WorkflowStepOutputCard, {
				stepId: 'draft',
				outputJson: '{"approved":true,"items":["a","b"]}',
				copied: false,
				onCopy: () => undefined,
			}),
		)
		expect(outputHtml).toContain('Structured output')
		expect(outputHtml).toContain('Copy JSON')
		expect(outputHtml).toContain('data-artifact-mode="json"')
	})

	it('renders ChatAttachmentPreviewView with diff detection and search highlights', () => {
		const html = renderToStaticMarkup(
			createElement(ChatAttachmentPreviewView, {
				filename: 'changes.diff',
				mediaType: 'text/plain',
				downloadHref: '/api/v1/orgs/o/agents/a/files/f1?download=1',
				content: [
					'diff --git a/app.ts b/app.ts',
					'--- a/app.ts',
					'+++ b/app.ts',
					'@@ -1,1 +1,1 @@',
					'-const oldVal = 1',
					'+const newVal = 2',
				].join('\n'),
				loading: false,
				searchQuery: 'newVal',
				copied: false,
				onSearchQueryChange: () => undefined,
				onCopyContent: () => undefined,
				onRetry: () => undefined,
			}),
		)
		expect(html).toContain('data-chat-attachment-preview')
		expect(html).toContain('data-artifact-mode="diff"')
		expect(html).toContain('<mark')
		expect(html).toContain('Copy file')
	})
})

describe('inline worker helpers', () => {
	it('picks unique default worker names', () => {
		expect(uniqueInlineWorkerName([])).toBe('worker')
		expect(uniqueInlineWorkerName(['worker'])).toBe('worker-2')
		expect(uniqueInlineWorkerName(['worker', 'worker-2', 'other'])).toBe('worker-3')
	})

	it('validates worker names against slug rules and duplicates', () => {
		const workers = [{ name: 'research' }, { name: 'research' }]
		expect(inlineWorkerNameProblem({ name: '', index: 0, workers })).toBe('Enter a worker name.')
		expect(inlineWorkerNameProblem({ name: 'BadName', index: 0, workers })).toContain(
			'lowercase letter',
		)
		expect(inlineWorkerNameProblem({ name: 'research', index: 1, workers })).toContain(
			'already named "research"',
		)
		expect(inlineWorkerNameProblem({ name: 'writer_1', index: 0, workers })).toBeNull()
	})

	it('splits known and unknown saved tool names', () => {
		expect(splitWorkerTools(['workspace', 'customTool', 'webSearch'])).toEqual({
			known: ['workspace', 'webSearch'],
			unknown: ['customTool'],
		})
	})

	it('summarizes effective model and concurrency', () => {
		expect(
			summarizeInlineWorkerEffective({
				worker: { modelId: undefined },
				parentModelLabel: 'Claude Sonnet',
				modelLabelForId: (id) => `Model ${id}`,
			}),
		).toBe('Claude Sonnet (same as this agent)')

		expect(
			summarizeInlineWorkerEffective({
				worker: { modelId: 'openai/gpt-5-mini' },
				parentModelLabel: 'Claude Sonnet',
				modelLabelForId: () => 'GPT-5 Mini',
			}),
		).toBe('GPT-5 Mini')
	})

	it('renders a per-worker max concurrent runs field', () => {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
		const html = renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client: queryClient },
				createElement(InlineWorkersEditor, {
					value: [
						{
							name: 'scout',
							templateId: 'worker',
							description: 'Looks things up',
							toolsAllowlist: ['workspace'],
							mode: 'wait',
							maxConcurrent: 3,
						},
					],
					parent: {
						orgId: 'o',
						modelId: 'test/model',
						maxConcurrent: 5,
						models: [],
						byokModels: [],
						byok: {
							orgId: 'o',
							activeProviders: new Set<string>(),
							unifiedGateways: new Set<string>(),
						},
					},
					disabled: false,
					problem: null,
					onChange: () => undefined,
				}),
			),
		)
		expect(html).toContain('Max concurrent runs')
		expect(html).toContain('value="3"')
		expect(html).toContain('placeholder="5 (agent limit)"')
		expect(html).toContain('Can only lower this agent')
		expect(html).toContain('They share this agent')
	})
})

describe('settings attention helpers and markup', () => {
	it('derives skipped sub-agents by reason', () => {
		const agentsById = new Map<string, DelegatedAgentInfo>([
			['a1', { id: 'a1', name: 'Active', status: 'active' }],
			['a2', { id: 'a2', name: 'Paused helper', status: 'suspended' }],
		])
		expect(
			deriveSkippedSubAgents({
				entries: [
					{ agentId: 'a1', mode: 'wait' },
					{ agentId: 'a2', mode: 'wait' },
					{ agentId: 'missing-id', mode: 'wait' },
					{ agentId: 'self', mode: 'wait' },
				],
				currentAgentId: 'self',
				agentsById,
				agentsLoaded: true,
			}),
		).toEqual([
			{ agentId: 'a2', name: 'Paused helper', reason: 'paused' },
			{ agentId: 'missing-id', name: 'missing-id', reason: 'unavailable' },
		])
		expect(
			deriveSkippedSubAgents({
				entries: [{ agentId: 'missing-id', mode: 'wait' }],
				agentsById,
				agentsLoaded: false,
			}),
		).toEqual([])
	})

	it('derives failed MCP servers with saved error text', () => {
		const saved = [
			{
				name: 'github',
				url: 'https://mcp.example.com/github',
				approval: 'auto' as const,
				transport: 'auto' as const,
				elicitation: 'off' as const,
			},
			{
				name: 'slack',
				url: 'https://mcp.example.com/slack',
				approval: 'auto' as const,
				transport: 'auto' as const,
				elicitation: 'off' as const,
			},
		]
		expect(
			deriveFailedMcpServers({
				saved,
				statuses: [
					{
						name: 'github',
						url: 'https://mcp.example.com/github',
						state: 'failed',
						authUrl: null,
						error: '401 Unauthorized',
					},
					{
						name: 'slack',
						url: 'https://mcp.example.com/slack',
						state: 'ready',
						authUrl: null,
						error: null,
						toolCount: 5,
					},
				],
			}),
		).toEqual([{ name: 'github', error: '401 Unauthorized' }])
	})

	it('renders nothing when there are no issues and renders details when issues exist', () => {
		expect(
			renderToStaticMarkup(
				createElement(SettingsAttentionView, {
					skippedAgents: [],
					failedServers: [],
				}),
			),
		).toBe('')

		const html = renderToStaticMarkup(
			createElement(SettingsAttentionView, {
				skippedAgents: [
					{ agentId: 'a2', name: 'Paused helper', reason: 'paused' },
					{ agentId: 'a3', name: 'gone-agent', reason: 'unavailable' },
				],
				failedServers: [{ name: 'github', error: '401 Unauthorized' }],
			}),
		)
		expect(html).toContain('data-settings-attention')
		expect(html).toContain('2 sub-agents are skipped')
		expect(html).toContain('Paused helper')
		expect(html).toContain('no longer in this organization')
		expect(html).toContain('1 app failed to connect')
		expect(html).toContain('github')
		expect(html).toContain('401 Unauthorized')
	})
})
