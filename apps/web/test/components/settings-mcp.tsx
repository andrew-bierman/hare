// MCP fixtures of the agent-settings group.
import { McpCatalogBrowserView } from '@/components/agent-settings/mcp-catalog-browser'
import { McpSection } from '@/components/agent-settings/mcp-section'
import { McpFleetSummaryBar, McpServerCard } from '@/components/agent-settings/mcp-server-card'
import type { Fixture } from './fixture'
import { LONG_NAME, LONG_SENTENCE, LONG_URL, many, SPACED_NAME } from './hostile'
import { APP_API, definitionOf, inAgent, inForm, SERVERS, SLUG, STATUSES } from './settings-harness'

const noop = () => {}
const agent = { id: 'a', name: LONG_NAME, versionNumber: 3 } as never
const serverDefinition = definitionOf({ mcp: { servers: SERVERS } })

const catalogEntries = many(6, (i) => ({
	id: `entry_${i}`,
	source: i % 2 ? 'registry' : 'curated',
	title: i === 1 ? LONG_NAME : SPACED_NAME,
	description: LONG_SENTENCE,
	url: `${LONG_URL}/${i}`,
	transport: 'streamable-http',
	requiresAuth: i % 3 === 0,
	headers: [{ name: `X-${LONG_NAME}` }],
	websiteUrl: LONG_URL,
	repositoryUrl: LONG_URL,
})) as never[]

const serverCard = (name: string, extra: Partial<Parameters<typeof McpServerCard>[0]> = {}) => {
	const index = SERVERS.findIndex((s) => s.name === name)
	return (
		<McpServerCard
			index={index}
			orgId="o"
			agentId="a"
			canEdit
			server={serverDefinition.mcp.servers[index]}
			isSaved
			status={STATUSES[index] as never}
			statusesError={false}
			problem={null}
			copiedUrl={false}
			disabled={false}
			onCopyUrl={noop}
			onApprovalChange={noop}
			onElicitationChange={noop}
			onTransportChange={noop}
			onRemove={noop}
			{...extra}
		/>
	)
}

export const mcpFixtures: Fixture[] = [
	{
		file: 'agent-settings/mcp-catalog-browser.tsx',
		render: () => (
			<McpCatalogBrowserView
				open
				query={LONG_URL}
				entries={catalogEntries}
				configuredUrls={new Set([`${LONG_URL}/0`])}
				degraded
				onToggleOpen={noop}
				onQueryChange={noop}
				onFilterChange={noop}
				onAdd={noop}
			/>
		),
		ready: LONG_NAME,
	},
	{
		file: 'agent-settings/mcp-section.tsx',
		render: () =>
			inAgent(
				{ getMcpStatus: STATUSES },
				inForm(serverDefinition, (form, advancedGroup) => (
					<McpSection
						form={form}
						disabled={false}
						agent={agent}
						definition={serverDefinition}
						userId="u"
						orgId="o"
						canEdit
						advancedGroup={advancedGroup}
					/>
				)),
			),
		api: APP_API,
		ready: '1234 tools',
	},
	{
		file: 'agent-settings/mcp-server-card.tsx',
		state: 'connected',
		render: () =>
			inAgent(
				{},
				<div className="flex flex-col gap-3">
					<McpFleetSummaryBar
						summary={{
							total: 10,
							saved: 9,
							unsaved: 1,
							connected: 5,
							needsAuth: 2,
							connecting: 1,
							failed: 1,
							totalTools: 12_345,
						}}
						onRefresh={noop}
					/>
					{serverCard(SLUG, { copiedUrl: true })}
				</div>,
			),
		api: APP_API,
		ready: 'X-Enterprise-Authorization',
	},
	{
		// Short name and URL, so only the card's own button rows can overflow.
		file: 'agent-settings/mcp-server-card.tsx',
		state: 'connected, short URL',
		render: () =>
			inAgent(
				{},
				serverCard(SLUG, {
					server: { ...serverDefinition.mcp.servers[0], name: 'github', url: 'https://a.co/mcp' },
				}),
			),
		api: APP_API,
		ready: '1234 tools',
	},
	{
		file: 'agent-settings/mcp-server-card.tsx',
		state: 'failed and unsaved',
		render: () =>
			inAgent(
				{},
				<div className="flex flex-col gap-3">
					{serverCard('failing-server', { problem: 'Use a public https URL.' })}
					{serverCard('sign-in-server', {
						isSaved: false,
						suggestedHeaders: [{ name: `X-${LONG_NAME}` }] as never,
					})}
				</div>,
			),
		api: APP_API,
		ready: `X-${LONG_NAME}`,
	},
]
