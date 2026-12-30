// Compact attention notice at the top of agent settings for skipped sub-agents and failed MCP servers.
import type { AgentDefinition } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { TriangleAlertIcon } from 'lucide-react'
import { Component, type ReactNode, Suspense, useMemo } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { agentsQuery } from '@/lib/agent-queries'
import { HareAgentProvider, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { deriveFailedMcpServers, type FailedMcpServer } from '@/lib/mcp-management'
import {
	type DelegatedAgentInfo,
	deriveSkippedSubAgents,
	type SkippedSubAgent,
} from '@/lib/multi-agent-ux'

class SilentErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
	override state = { failed: false }

	static getDerivedStateFromError() {
		return { failed: true }
	}

	override render() {
		if (this.state.failed) return null
		return this.props.children
	}
}

/** Presentational attention alert, exported for direct SSR/unit testing. */
export function SettingsAttentionView({
	skippedAgents,
	failedServers,
}: {
	skippedAgents: readonly SkippedSubAgent[]
	failedServers: readonly FailedMcpServer[]
}) {
	if (skippedAgents.length === 0 && failedServers.length === 0) return null

	const hasMultipleIssues = skippedAgents.length > 0 && failedServers.length > 0
	const title = hasMultipleIssues
		? 'Some connections and sub-agents need attention'
		: skippedAgents.length > 0
			? `${skippedAgents.length} ${skippedAgents.length === 1 ? 'sub-agent is' : 'sub-agents are'} skipped`
			: `${failedServers.length} ${failedServers.length === 1 ? 'app' : 'apps'} failed to connect`

	return (
		<Alert variant="destructive" className="mb-6" data-settings-attention>
			<TriangleAlertIcon />
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription className="flex flex-col gap-2">
				{skippedAgents.length > 0 && (
					<div className="flex flex-col gap-1">
						{hasMultipleIssues && (
							<span className="font-medium">
								{skippedAgents.length}{' '}
								{skippedAgents.length === 1 ? 'sub-agent is' : 'sub-agents are'} skipped
							</span>
						)}
						<ul className="list-disc space-y-0.5 pl-4">
							{skippedAgents.map((agent) => (
								<li key={agent.agentId}>
									<span className="font-medium">{agent.name}</span>:{' '}
									{agent.reason === 'paused' ? 'paused' : 'no longer in this organization'}
								</li>
							))}
						</ul>
					</div>
				)}
				{failedServers.length > 0 && (
					<div className="flex flex-col gap-1">
						{hasMultipleIssues && (
							<span className="font-medium">
								{failedServers.length} {failedServers.length === 1 ? 'app' : 'apps'} failed to
								connect
							</span>
						)}
						<ul className="list-disc space-y-0.5 pl-4">
							{failedServers.map((server) => (
								<li key={server.name}>
									<span className="font-mono text-xs font-medium">{server.name}</span>
									{server.error ? `: ${server.error}` : ': connection failed'}
								</li>
							))}
						</ul>
					</div>
				)}
			</AlertDescription>
		</Alert>
	)
}

function SettingsAttentionWithMcp({
	skippedAgents,
	savedServers,
}: {
	skippedAgents: readonly SkippedSubAgent[]
	savedServers: AgentDefinition['mcp']['servers']
}) {
	const hare = useHareAgent()
	const statuses = useQuery(callQuery(hare, 'getMcpStatus'))
	const failedServers = useMemo(
		() => deriveFailedMcpServers({ saved: savedServers, statuses: statuses.data }),
		[savedServers, statuses.data],
	)
	return <SettingsAttentionView skippedAgents={skippedAgents} failedServers={failedServers} />
}

/** Shows skipped sub-agents and failed MCP server connections above the settings form. */
export function SettingsAttention({
	orgId,
	agentId,
	userId,
	definition,
}: {
	orgId: string
	agentId: string
	userId: string
	definition: AgentDefinition
}) {
	const orgAgentsQuery = useQuery(agentsQuery(orgId))
	const agentsById = useMemo(
		() =>
			new Map<string, DelegatedAgentInfo>(
				(orgAgentsQuery.data?.agents ?? []).map((a) => [a.id, a]),
			),
		[orgAgentsQuery.data?.agents],
	)
	const skippedAgents = useMemo(
		() =>
			deriveSkippedSubAgents({
				entries: definition.subAgents.agents,
				currentAgentId: agentId,
				agentsById,
				agentsLoaded: Boolean(orgAgentsQuery.data),
			}),
		[definition.subAgents.agents, agentId, agentsById, orgAgentsQuery.data],
	)

	if (definition.mcp.servers.length === 0) {
		return <SettingsAttentionView skippedAgents={skippedAgents} failedServers={[]} />
	}

	return (
		<SilentErrorBoundary>
			<ClientOnly
				fallback={<SettingsAttentionView skippedAgents={skippedAgents} failedServers={[]} />}
			>
				<Suspense
					fallback={<SettingsAttentionView skippedAgents={skippedAgents} failedServers={[]} />}
				>
					<HareAgentProvider agentId={agentId} userId={userId}>
						<SettingsAttentionWithMcp
							skippedAgents={skippedAgents}
							savedServers={definition.mcp.servers}
						/>
					</HareAgentProvider>
				</Suspense>
			</ClientOnly>
		</SilentErrorBoundary>
	)
}
