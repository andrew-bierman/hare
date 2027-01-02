import { type ReactNode, useState } from 'react'
import { vi } from 'vitest'
import { page } from 'vitest/browser'
import {
	ActivityStats,
	AgentList,
	LiveRuns,
	RecentRuns,
	ToolUse,
	TopAgents,
	Triggers,
} from '@/components/activity-cards'
import { Row, Rows, Section } from '@/components/activity-card-primitives'
import { AgentConfigurePane } from '@/components/agent-configure-pane'
import { ImportAgentDialog } from '@/components/agent-export-import'
import { AgentFilePreviewDialog } from '@/components/agent-file-preview'
import type { McpServerStatus } from '@hare/definition'
import { AgentInspector, type InspectorTab } from '@/components/agent-inspector'
import { MemoryEditorView } from '@/components/agent-memory'
import { AgentSettingsForm } from '@/components/agent-settings'
import { AgentVersions } from '@/components/agent-versions'
import { SkillEditorCard } from '@/components/agent-skill-editor'
import { AgentSkills } from '@/components/agent-skills'
import { AgentWebhooks } from '@/components/agent-webhooks'
import { Button } from '@/components/ui/button'
import { AgentMenu, AgentRemovalSection } from '@/components/agent-lifecycle'
import { AgentsPage } from '@/components/agents-page'
import { ArtifactPreview } from '@/components/artifact-preview'
import { VaultedToolOutputControl } from '@/components/tool-output-viewer'
import { VaultedToolOutputDialog } from '@/components/tool-output-viewer-dialog'
import { SidebarProvider } from '@/components/ui/sidebar'
import { HareAgentProvider } from '@/lib/hare-chat'
import type { Fixture } from '../fixture'
import {
	ISO_DATE,
	LONG_CODE,
	LONG_EMAIL,
	LONG_FILENAME,
	LONG_ID,
	LONG_MODEL,
	LONG_NAME,
	LONG_TOOL,
	LONG_URL,
	LONG_WORD,
	SPACED_NAME,
	many,
} from '../hostile'
import { runs, settings, uploaded, skill, webhook, agentApi, server } from './agent-data'
import { resetFake } from './fakes'

const NOW = Date.parse(ISO_DATE)
const noop = () => {}

async function click(name: string | RegExp, role: 'button' | 'tab' = 'button') {
	await page.getByRole(role, { name }).first().click()
}

const Padded = ({ children }: { children: ReactNode }) => (
	<div className="@container/main -m-4 flex flex-col gap-4 p-4">{children}</div>
)

/** A server with nothing long about it, so only the row's own buttons can overflow. */
const ordinary: McpServerStatus = {
	name: 'github',
	url: 'https://example.com/mcp',
	state: 'ready',
	authUrl: null,
	error: null,
	authState: 'authenticated',
	toolCount: 12,
}

function Inspector({ name = LONG_NAME, servers }: { name?: string; servers?: McpServerStatus[] }) {
	const [tab, setTab] = useState<InspectorTab>('apps')
	resetFake({
		stub: {
			getMcpStatus: servers ?? [
				server(LONG_TOOL, 'ready'),
				server('analytics', 'ready'),
				server(LONG_NAME, 'failed'),
			],
			getSubAgentMcpStatus: servers
				? []
				: [{ agentId: 'b', agentName: LONG_NAME, servers: [server('crm', 'connecting')] }],
			getMemory: `${LONG_URL}\n${LONG_WORD}`,
		},
	})
	return (
		<HareAgentProvider agentId="a" userId="u">
			<AgentInspector
				orgId="o"
				agentId="a"
				userId="u"
				agentName={name}
				open
				onOpenChange={noop}
				triggerRef={{ current: null }}
				tab={tab}
				onTabChange={setTab}
			/>
		</HareAgentProvider>
	)
}

const memory = (mode: 'edit' | 'preview') => (
	<Padded>
		<MemoryEditorView
			agentId={LONG_ID}
			value={`# ${LONG_WORD}\n\n${LONG_URL}\n\n${'word '.repeat(2000)}`}
			dirty
			saving={false}
			maxTokens={500}
			defaultMode={mode}
			onChange={noop}
			onSave={noop}
			onRevert={noop}
			onClear={noop}
		/>
	</Padded>
)

const inShell = (node: ReactNode) => (
	<SidebarProvider className="-m-4 flex min-h-0 w-auto flex-col [--header-height:3rem]">
		{node}
	</SidebarProvider>
)

const preview = (content: string, props: { filename?: string; highlightQuery?: string } = {}) => (
	<Padded>
		<ArtifactPreview
			content={content}
			toolName={LONG_TOOL}
			{...props}
			className="max-h-96 overflow-hidden rounded-md border bg-muted/30"
		/>
	</Padded>
)

const csv = [
	many(14, (i) => `column_header_${i}`).join(','),
	...many(5, () => many(14, (i) => (i ? `value_${i}` : LONG_ID)).join(',')),
].join('\n')
const diff = many(3, (i) =>
	[
		`diff --git a/src/${LONG_WORD}${i}.ts b/src/${LONG_WORD}${i}.ts`,
		`--- a/src/${LONG_WORD}${i}.ts`,
		`+++ b/src/${LONG_WORD}${i}.ts`,
		'@@ -1,2 +1,2 @@',
		`-${LONG_CODE}`,
		`+${LONG_CODE}`,
	].join('\n'),
).join('\n')
const log = many(8, (i) => `2026-12-30T12:00:0${i}Z ${i % 2 ? 'ERROR' : 'WARN'} ${LONG_URL}`).join(
	'\n',
)

const outputRef = { id: LONG_ID, totalChars: 9_876_543, totalLines: 123_456 }

export const fixtures: Fixture[] = [
	{
		file: 'activity-card-primitives.tsx',
		render: () => (
			<Padded>
				<Section title="Recent runs" description="How the latest runs ended">
					<Rows>
						<Row
							title={LONG_NAME}
							detail={LONG_URL}
							value="1,234,567 runs"
							note={LONG_WORD.slice(0, 20)}
						/>
					</Rows>
				</Section>
			</Padded>
		),
		ready: LONG_NAME,
	},
	{
		file: 'activity-cards.tsx',
		render: () => (
			<Padded>
				<ActivityStats
					totals={{
						runs: 123456789,
						completed: 123000000,
						failed: 456789,
						stopped: 123,
						medianDurationMs: 987654321,
						inputTokens: 987654321987,
						outputTokens: 987654321987,
						toolCalls: 987654321,
						toolFailures: 12345,
					}}
				/>
				<LiveRuns runs={runs.slice(0, 2).map((run) => ({ ...run, status: 'running' }))} />
				<RecentRuns runs={runs} />
				<TopAgents
					agents={[
						{
							agentId: 'a',
							agentName: LONG_NAME,
							runs: 123456,
							failed: 999,
							tokens: 987654321,
							lastRunAt: NOW,
						},
					]}
				/>
				<ToolUse tools={[{ tool: LONG_TOOL, server: LONG_NAME, calls: 123456, failures: 999 }]} />
				<Triggers
					triggers={[
						{
							agentId: 'a',
							agentName: LONG_NAME,
							kind: 'webhook',
							enabled: false,
							lastDelivery: 'rejected',
							lastRejectedAt: NOW,
							lastRejectionReason: 'member_left',
							runs: 123456,
							failed: 999,
							lastRunAt: NOW,
						} as never,
					]}
				/>
				<AgentList
					renderMenu={() => <Button size="icon-sm" aria-label="More actions" />}
					agents={many(7, (i) => ({
						id: `a${i}`,
						name: `${i}${LONG_NAME}`,
						modelLabel: LONG_MODEL,
						lastActivityMs: NOW,
					}))}
				/>
			</Padded>
		),
		ready: LONG_NAME,
	},
	{
		file: 'agent-configure-pane.tsx',
		render: () => (
			<div className="-m-4 flex h-svh flex-col">
				<AgentConfigurePane agentId="a" userId="u" showHeader />
			</div>
		),
		api: agentApi,
		ready: LONG_WORD,
	},
	{
		file: 'agent-settings.tsx',
		render: () => (
			<Padded>
				<AgentSettingsForm settings={settings} userId="u" />
			</Padded>
		),
		api: agentApi,
		ready: LONG_WORD,
	},
	{
		file: 'agent-versions.tsx',
		render: () => (
			<Padded>
				<AgentVersions orgId="o" agentId="a" canEdit />
			</Padded>
		),
		api: [
			[
				/^GET .*\/orgs\/o\/agents\/a\/versions/,
				{
					versions: [
						{
							number: 12,
							createdAt: ISO_DATE,
							createdBy: LONG_NAME,
							active: true,
							changed: [
								'model',
								'instructions',
								`mcp.servers.${LONG_TOOL}`,
								`tools.${LONG_TOOL}`,
								LONG_URL,
								LONG_WORD,
								'spending.cap',
								'voice.enabled',
							],
						},
						...many(6, (i) => ({
							number: 11 - i,
							createdAt: ISO_DATE,
							createdBy: i % 2 ? LONG_EMAIL : LONG_NAME,
							active: false,
							changed: [`mcp.servers.${LONG_TOOL}_${i}`, LONG_URL, LONG_WORD],
						})),
						{ number: 1, createdAt: ISO_DATE, createdBy: null, active: false, changed: [] },
					],
				},
			],
		],
		ready: LONG_NAME,
	},
	{
		file: 'agent-export-import.tsx',
		render: () => <ImportAgentDialog orgId="o" open onOpenChange={noop} hideTrigger />,
		api: [
			[
				/^POST .*import\/preview/,
				{
					definition: { name: LONG_NAME, instructions: LONG_URL },
					capabilities: [],
					notices: [{ kind: 'model-swapped', field: 'model.id', from: LONG_MODEL, to: LONG_MODEL }],
					preview: {
						name: LONG_NAME,
						model: { id: LONG_MODEL, fallbackId: `${LONG_MODEL}-fb`, reasoningEffort: 'low' },
						voice: { enabled: true, ttsModel: LONG_MODEL, sttModel: LONG_MODEL, speaker: 's' },
						tools: [LONG_TOOL, LONG_WORD],
						mcpServers: [{ name: LONG_TOOL, url: LONG_URL, approval: 'always' }],
						capabilities: [],
					},
				},
			],
		],
		act: async () => {
			const input = await vi.waitFor(() => {
				const found = document.querySelector<HTMLInputElement>('#import-agent-file')
				if (!found) throw new Error('no file input')
				return found
			})
			const data = new DataTransfer()
			data.items.add(new File(['{}'], `${LONG_FILENAME}.json`, { type: 'application/json' }))
			input.files = data.files
			input.dispatchEvent(new Event('change', { bubbles: true }))
			await click('Inspect JSON')
		},
		ready: LONG_URL,
	},
	{
		file: 'agent-file-preview.tsx',
		render: () => (
			<AgentFilePreviewDialog file={uploaded(1)} mode="text" open onOpenChange={noop} />
		),
		api: agentApi,
		ready: LONG_URL,
	},
	{
		file: 'agent-inspector.tsx',
		state: 'files tab',
		render: () => <Inspector />,
		api: agentApi,
		act: () => click('Files', 'tab'),
		ready: `7_${LONG_FILENAME}`,
	},
	{
		file: 'agent-inspector.tsx',
		state: 'apps tab',
		render: () => <Inspector />,
		api: agentApi,
		ready: LONG_TOOL,
	},
	{
		file: 'agent-inspector.tsx',
		state: 'apps tab, short names',
		render: () => <Inspector name="Helper" servers={[ordinary]} />,
		api: agentApi,
		ready: 'Refresh tools',
	},
	{
		file: 'agent-inspector.tsx',
		state: 'memory tab',
		render: () => <Inspector />,
		api: agentApi,
		act: () => click('Memory', 'tab'),
		ready: LONG_URL,
	},
	{ file: 'agent-memory.tsx', state: 'edit', render: () => memory('edit'), ready: LONG_URL },
	{ file: 'agent-memory.tsx', state: 'preview', render: () => memory('preview'), ready: LONG_WORD },
	{
		file: 'agent-skill-editor.tsx',
		render: () => (
			<Padded>
				<SkillEditorCard
					orgId="o"
					agentId="a"
					existing={skill(1)}
					onCancel={noop}
					onSaved={async () => {}}
				/>
			</Padded>
		),
		ready: LONG_WORD,
	},
	{
		file: 'agent-skills.tsx',
		render: () => (
			<Padded>
				<AgentSkills orgId="o" agentId="a" canEdit />
			</Padded>
		),
		api: agentApi,
		act: () => click(new RegExp(`^/weekly-0`)),
		ready: LONG_CODE,
	},
	{
		file: 'agent-webhooks.tsx',
		render: () => (
			<Padded>
				<AgentWebhooks orgId="o" agentId="a" canEdit workflow={LONG_WORD} />
			</Padded>
		),
		api: [[/^POST .*\/webhook/, { ...webhook, secret: `whsec_${LONG_ID}` }], ...agentApi],
		act: async () => {
			await click('Rotate secret')
			await page.getByRole('dialog').getByRole('button', { name: 'Rotate secret' }).click()
			await click(/Test signed request/)
		},
		ready: 'Copy your signing secret now',
	},
	{
		file: 'agent-lifecycle.tsx',
		render: () =>
			inShell(
				<div className="p-4">
					<AgentRemovalSection orgId="o" agentId="a0" />
					<AgentMenu orgId="o" agentId="a0" />
				</div>,
			),
		api: [
			[
				/^GET .*\/agents(\?|$)/,
				{
					role: 'owner',
					agents: [{ id: 'a0', name: LONG_NAME, templateId: 't', modelId: 'm', status: 'active' }],
				},
			],
		],
		act: () => click(`More actions for ${LONG_NAME}`),
		ready: 'Archive or delete',
	},
	{
		file: 'agents-page.tsx',
		render: () => inShell(<AgentsPage />),
		api: [
			[
				/^GET .*\/agents\/options/,
				{ templates: [{ id: 't', title: SPACED_NAME }], models: [{ id: 'm', label: LONG_MODEL }] },
			],
			[
				/^GET .*\/agents/,
				{
					role: 'owner',
					agents: many(6, (i) => ({
						id: `a${i}`,
						name: i ? `${i}${LONG_NAME}` : LONG_EMAIL,
						templateId: 't',
						modelId: 'm',
						status: i % 2 ? 'suspended' : 'active',
					})),
				},
			],
		],
		ready: LONG_NAME,
	},
	{
		file: 'artifact-preview.tsx',
		state: 'diff',
		render: () => preview(diff),
		ready: LONG_WORD,
	},
	{
		file: 'artifact-preview.tsx',
		state: 'long filename, highlight matches',
		render: () =>
			preview(`${LONG_URL}\n${LONG_WORD}`, {
				filename: LONG_FILENAME,
				highlightQuery: 'http',
			}),
		ready: LONG_WORD,
	},
	{
		file: 'artifact-preview-views.tsx',
		state: 'json',
		render: () => preview(JSON.stringify({ [LONG_ID]: LONG_URL, list: [LONG_WORD] })),
		ready: LONG_URL,
	},
	{
		file: 'artifact-preview-structured.tsx',
		state: 'table',
		render: () => preview(csv, { filename: `${LONG_FILENAME}.csv` }),
		ready: LONG_ID,
	},
	{
		file: 'artifact-preview-structured.tsx',
		state: 'log',
		render: () => preview(log, { filename: 'server.log' }),
		ready: LONG_URL,
	},
	{
		file: 'tool-output-viewer.tsx',
		render: () => (
			<Padded>
				<VaultedToolOutputControl
					output={{ _toolOutput: { ...outputRef, hint: 'Call read_tool_output.' } }}
				/>
			</Padded>
		),
		ready: LONG_ID,
	},
	{
		file: 'tool-output-viewer-dialog.tsx',
		render: () => {
			resetFake({
				stub: {
					readToolOutput: {
						id: LONG_ID,
						toolCallId: 'tc',
						toolName: LONG_TOOL,
						contentType: 'text',
						totalChars: 9_876_543,
						totalLines: 123_456,
						truncatedAtStore: true,
						mode: 'chars',
						startOffset: 1_000_000,
						endOffset: 1_008_000,
						hasMore: true,
						nextOffset: 1_008_000,
						content: `${LONG_URL}\n${LONG_WORD}`,
					},
				},
			})
			return (
				<HareAgentProvider agentId="a" userId="u">
					<VaultedToolOutputDialog outputRef={outputRef} open onOpenChange={noop} />
				</HareAgentProvider>
			)
		},
		api: agentApi,
		ready: LONG_URL,
	},
]
