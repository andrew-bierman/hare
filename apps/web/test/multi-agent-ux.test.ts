import type { WorkflowStepRunView } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SubAgentDelegationSummary } from '../src/components/agent-settings/sub-agents-section'
import { ChatAttachmentPreviewView } from '../src/components/chat-attachment-preview-dialog'
import {
	WorkflowRunProgressBar,
	WorkflowStepOutputCard,
} from '../src/components/workflow-run-observability'
import {
	type DelegatedAgentInfo,
	filterWorkflowRuns,
	formatCompactDurationMs,
	summarizeDelegationFleet,
	summarizeWorkflowRunSteps,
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

	it('summarizes wait/background modes, milestones, paused targets, and missing targets', () => {
		const agentsById = new Map<string, DelegatedAgentInfo>([
			['a1', { id: 'a1', name: 'Researcher', status: 'active' }],
			['a2', { id: 'a2', name: 'Writer', status: 'suspended' }],
		])
		const summary = summarizeDelegationFleet({
			entries: [
				{ agentId: 'a1', mode: 'wait' },
				{
					agentId: 'a2',
					mode: 'background',
					milestones: { names: ['outline', 'draft'], mode: 'narrate' },
				},
				{ agentId: 'a3', mode: 'background' },
			],
			agentsById,
			agentsLoaded: true,
		})
		expect(summary).toEqual({
			total: 3,
			max: 5,
			waitCount: 1,
			backgroundCount: 2,
			withMilestonesCount: 1,
			totalMilestones: 2,
			pausedCount: 1,
			missingCount: 1,
			overMilestoneLimitCount: 0,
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
					max: 5,
					waitCount: 1,
					backgroundCount: 1,
					withMilestonesCount: 1,
					totalMilestones: 3,
					pausedCount: 1,
					missingCount: 0,
					overMilestoneLimitCount: 0,
				},
				maxConcurrent: 4,
				maxBudgetMs: 900_000,
			}),
		)
		expect(html).toContain('data-sub-agent-delegation-summary')
		expect(html).toContain('2 / 5 sub-agents')
		expect(html).toContain('1 wait')
		expect(html).toContain('1 background')
		expect(html).toContain('3 milestones')
		expect(html).toContain('1 paused')
		expect(html).toContain('Max 4 concurrent')
		expect(html).toContain('15m budget')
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
