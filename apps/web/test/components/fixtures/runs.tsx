// Everything about an agent's runs: connections in chat, schedules, history search and workflows.
import { page, userEvent } from 'vitest/browser'
import { McpConnection, McpConnectionsNotice } from '@/components/mcp-connections'
import { ScheduleForm } from '@/components/schedule-form'
import { SchedulesSection } from '@/components/schedules-section'
import { ThreadSearchDialog } from '@/components/thread-search-dialog'
import {
	WorkflowRunFilterBar,
	WorkflowRunProgressBar,
	WorkflowStepOutputCard,
} from '@/components/workflow-run-observability'
import { RunDetail, RunForm, RunList } from '@/components/workflow-runs'
import type { Fixture } from '../fixture'
import { ISO_DATE, LONG_CODE, LONG_ID, LONG_NAME, LONG_SENTENCE } from '../hostile'
import { LONG_URL, many, SPACED_NAME } from '../hostile'
import { connectedServer, SLUG } from './fake-hare'
import { inPage } from './in-shell'

const at = Date.parse(ISO_DATE)
const noop = () => {}
const agent = { orgId: 'o', agentId: 'a' }
const WORKFLOW = 'quarterly-enterprise-finance-reconciliation-all'
const outputJson = JSON.stringify({ url: LONG_URL, id: LONG_ID, code: LONG_CODE }, null, 2)

const step = (index: number, status: string) => ({
	id: `collect_enterprise_telemetry_al${index}`,
	type: index === 1 ? 'approval' : 'agent',
	status,
	text: LONG_SENTENCE,
	output: index === 0 ? { url: LONG_URL, id: LONG_ID } : null,
	error: status === 'failed' ? `Request to ${LONG_URL} failed` : null,
	costMicroUsd: 987_654_321_000,
	startedAt: at - 98_765_432,
	endedAt: at,
})

const summary = (index: number) => ({
	runId: `run_${index}`,
	agentId: 'a',
	workflow: WORKFLOW,
	trigger: 'schedule',
	status: index === 0 ? 'running' : 'failed',
	error: null,
	costMicroUsd: 987_654_321_000,
	createdAt: at,
	endedAt: null,
})

const detail = {
	...summary(0),
	status: 'waiting',
	error: `Request to ${LONG_URL} failed`,
	input: LONG_SENTENCE,
	steps: [step(0, 'completed'), step(1, 'waiting'), step(2, 'failed'), step(3, 'skipped')],
}

const runsApi: Fixture['api'] = [
	[/^GET .*\/workflow-runs\/run_0/, detail],
	[/^GET .*\/workflow-runs(\?|$)/, { runs: many(10, summary) }],
]

/** The workflows route's narrow left column, or its wide right one. */
const inWorkflows = (side: 'left' | 'right', children: React.ReactNode) =>
	inPage(
		<div className="mx-auto grid w-full max-w-6xl flex-1 content-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
			<div className="flex min-w-0 flex-col gap-6">{side === 'left' ? children : null}</div>
			<div className="min-w-0">{side === 'right' ? children : null}</div>
		</div>,
	)

export const fixtures: Fixture[] = [
	{
		file: 'mcp-connections.tsx',
		state: 'notice',
		render: () => (
			<div className="mx-auto w-full max-w-3xl">
				<McpConnectionsNotice />
			</div>
		),
		ready: `${LONG_NAME} · ${SLUG}`,
	},
	{
		file: 'mcp-connections.tsx',
		state: 'connected',
		render: () => inPage(<McpConnection status={connectedServer} />),
		ready: '123 tools',
	},
	{
		file: 'schedule-form.tsx',
		render: () =>
			inPage(
				<ScheduleForm
					nameInputRef={{ current: null }}
					name={LONG_NAME}
					onNameChange={noop}
					workflows={[WORKFLOW]}
					workflow={WORKFLOW}
					onWorkflowChange={noop}
					prompt={LONG_SENTENCE}
					onPromptChange={noop}
					scheduleExpr={`every ${LONG_URL}`}
					onScheduleExprChange={noop}
					timezone="America/Argentina/ComodRivadavia"
					onTimezoneChange={noop}
					defaultTimezone="UTC"
					minIntervalMinutes={1}
					maxPerAgent={50}
					atCapacity
					editingId={null}
					saving={false}
					onSubmit={noop}
					onCancelEdit={noop}
				/>,
			),
		ready: LONG_URL,
	},
	{
		file: 'schedules-section.tsx',
		render: () =>
			inPage(
				<SchedulesSection
					agentId="a"
					userId="u"
					enabled
					canEdit
					maxPerAgent={50}
					minIntervalMinutes={1}
					defaultTimezone="UTC"
					workflows={[WORKFLOW]}
				/>,
			),
		ready: `${LONG_NAME}4`,
	},
	{
		file: 'thread-search-dialog.tsx',
		render: () => <ThreadSearchDialog agentName={LONG_NAME} open onOpenChange={noop} />,
		act: async () => {
			await userEvent.fill(page.getByRole('combobox'), 'report')
			await userEvent.keyboard('{Enter}')
		},
		ready: { selector: '[role="option"]' },
	},
	{
		file: 'workflow-runs.tsx',
		state: 'form and list',
		render: () =>
			inWorkflows(
				'left',
				<>
					<RunForm
						agent={agent}
						workflows={[{ name: WORKFLOW, description: LONG_SENTENCE }]}
						onStarted={noop}
					/>
					<RunList agent={agent} openRunId="run_0" />
				</>,
			),
		api: runsApi,
		ready: { selector: 'ul[aria-label="Runs"] li' },
	},
	{
		file: 'workflow-runs.tsx',
		state: 'run detail',
		render: () => inWorkflows('right', <RunDetail agent={agent} runId="run_0" />),
		api: runsApi,
		ready: 'Your approval is needed',
	},
	{
		file: 'workflow-run-observability.tsx',
		render: () =>
			inPage(
				<>
					<WorkflowRunFilterBar
						statusFilter="all"
						searchQuery={`${SPACED_NAME} ${LONG_URL}`}
						showSearch
						onStatusFilterChange={noop}
						onSearchQueryChange={noop}
					/>
					<WorkflowRunProgressBar
						steps={
							['completed', 'running', 'waiting', 'failed', 'skipped'].map((status, i) =>
								step(i, status),
							) as never
						}
					/>
					<WorkflowStepOutputCard
						stepId="collect_enterprise_telemetry_all"
						outputJson={outputJson}
						copied
						onCopy={noop}
					/>
				</>,
			),
		ready: 'Structured output',
	},
]
