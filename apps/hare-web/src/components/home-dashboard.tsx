import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery } from '@tanstack/react-query'
import { ChartAreaInteractive } from '@/components/chart-area-interactive'
import { DataTable } from '@/components/data-table'
import { FirstRunPushPrompt } from '@/components/first-run-push-prompt'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { SectionCards } from '@/components/section-cards'
import { SiteHeader } from '@/components/site-header'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { dailySpendQuery, usageSummaryQuery } from '@/lib/usage'

export function HomeDashboard({ orgId }: { orgId: string }) {
	const summary = useQuery(usageSummaryQuery(orgId))
	const daily = useQuery(dailySpendQuery(orgId))
	const agents = useQuery(agentsQuery(orgId))
	const options = useQuery(newAgentOptionsQuery(orgId))

	const canCreate = agents.data ? AGENT_ADMIN_ROLES.includes(agents.data.role) : false
	const error = summary.error ?? daily.error ?? agents.error

	if (error) {
		return (
			<>
				<SiteHeader title="Home">{canCreate ? <NewAgentDialog orgId={orgId} /> : null}</SiteHeader>
				<div className="flex flex-1 flex-col gap-4 p-4 lg:p-6">
					<Empty>
						<EmptyHeader>
							<EmptyTitle>Could not load dashboard</EmptyTitle>
							<EmptyDescription>{error.message}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				</div>
			</>
		)
	}

	const summaryData = summary.data
	const dailyData = daily.data
	const agentsData = agents.data
	if (!summaryData || !dailyData || !agentsData) {
		return <SiteHeader title="Home" />
	}

	const spendByAgent = new Map(
		summaryData.todayByAgent.map((row) => [row.agentId, row.spendMicroUsd]),
	)
	const modelLabel = (id: string | null) =>
		(id && options.data?.models.find((m) => m.id === id)?.label) ?? id ?? 'No model'

	const tableRows = agentsData.agents.map((agent) => ({
		id: agent.id,
		name: agent.name,
		modelLabel: modelLabel(agent.modelId),
		todaySpendMicroUsd: spendByAgent.get(agent.id) ?? 0,
		lastActivityMs: dailyData.lastActivityByAgent[agent.id] ?? null,
	}))

	const activeAgentsCount = agentsData.agents.filter((a) => a.status === 'active').length

	return (
		<>
			<SiteHeader title="Home">{canCreate ? <NewAgentDialog orgId={orgId} /> : null}</SiteHeader>
			<div className="@container/main flex flex-1 flex-col gap-2">
				<div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
					<SectionCards
						mode={summaryData.mode}
						balanceMicroUsd={summaryData.balanceMicroUsd}
						status={summaryData.status}
						todayOrgSpendMicroUsd={summaryData.todayOrgSpendMicroUsd}
						dailyCapMicroUsd={summaryData.dailyCapMicroUsd}
						timeZone={dailyData.timeZone}
						agentsCount={agentsData.agents.length}
						activeAgentsCount={activeAgentsCount}
						turnsToday={dailyData.turnsToday}
					/>
					<div className="px-4 lg:px-6">
						<ChartAreaInteractive data={dailyData.days} timeZone={dailyData.timeZone} />
					</div>
					<div className="px-4 lg:px-6">
						<FirstRunPushPrompt hasAgents={agentsData.agents.length > 0} />
					</div>
					<DataTable data={tableRows} canCreate={canCreate} orgId={orgId} />
				</div>
			</div>
		</>
	)
}
