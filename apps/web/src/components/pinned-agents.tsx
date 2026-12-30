// The sidebar's pinned agents, each shown as its own character, with unpin on hover.
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from '@tanstack/react-router'
import { PinOffIcon } from 'lucide-react'
import { AgentPersona } from '@/components/persona/agent-persona'
import {
	SidebarGroup,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
} from '@/components/ui/sidebar'
import { agentsQuery } from '@/lib/agent-queries'
import { usePinnedAgents } from '@/lib/pinned-agents'
import { useAgentPersona } from '@/lib/use-persona'

export function PinnedAgents({ orgId }: { orgId: string }) {
	const { ids, toggle } = usePinnedAgents(orgId)
	const { data } = useQuery({ ...agentsQuery(orgId), enabled: ids.length > 0 })
	const pinned = ids.flatMap((id) => data?.agents.filter((agent) => agent.id === id) ?? [])
	if (pinned.length === 0) return null
	return (
		<SidebarGroup>
			<SidebarGroupLabel>Pinned</SidebarGroupLabel>
			<SidebarMenu>
				{pinned.map((agent) => (
					<PinnedAgent
						key={agent.id}
						orgId={orgId}
						agentId={agent.id}
						name={agent.name}
						onUnpin={() => toggle(agent.id)}
					/>
				))}
			</SidebarMenu>
		</SidebarGroup>
	)
}

function PinnedAgent({
	orgId,
	agentId,
	name,
	onUnpin,
}: {
	orgId: string
	agentId: string
	name: string
	onUnpin: () => void
}) {
	const pathname = useLocation({ select: (location) => location.pathname })
	const { look } = useAgentPersona({ orgId, agentId })
	return (
		<SidebarMenuItem>
			<SidebarMenuButton asChild tooltip={name} isActive={pathname === `/chat/${agentId}`}>
				<Link to="/chat/$agentId" params={{ agentId }} search={{ setup: undefined }}>
					<AgentPersona look={look} className="size-4" />
					<span>{name}</span>
				</Link>
			</SidebarMenuButton>
			<SidebarMenuAction showOnHover aria-label={`Unpin ${name}`} onClick={onUnpin}>
				<PinOffIcon />
			</SidebarMenuAction>
		</SidebarMenuItem>
	)
}
