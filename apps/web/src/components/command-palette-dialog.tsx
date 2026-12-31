// Lazy-loaded command palette dialog: multi-agent switcher, workspace navigation, org switcher, and actions.
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import {
	BotIcon,
	Building2Icon,
	CopyIcon,
	HomeIcon,
	KeyboardIcon,
	MessageSquareIcon,
	MonitorIcon,
	MoonIcon,
	PanelLeftIcon,
	PanelRightIcon,
	PinIcon,
	PinOffIcon,
	PlugIcon,
	ReceiptTextIcon,
	SearchIcon,
	ShieldIcon,
	SettingsIcon,
	SunIcon,
	UserIcon,
	UsersIcon,
	WorkflowIcon,
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { useShowActiveOrg } from '@/components/org-switcher'
import { Badge } from '@/components/ui/badge'
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
	CommandShortcut,
} from '@/components/ui/command'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { useSidebar } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { requestAgentAction } from '@/lib/agent-actions'
import { agentsQuery } from '@/lib/agent-queries'
import { usePinnedAgents } from '@/lib/pinned-agents'
import { authClient } from '@/lib/auth-client'
import {
	compactModelLabel,
	type NavigationDestination,
	orderAgentsForSwitcher,
	readRecentAgentIds,
	recordRecentAgentId,
} from '@/lib/command-palette'
import { useAgentsLive, useOrgsLive } from '@/lib/db'
import { orderOrgsForSwitcher, readRecentOrgIds } from '@/lib/org-switcher'

interface WorkspaceNavItem {
	readonly to: NavigationDestination
	readonly label: string
	readonly chord: string
	readonly keywords: readonly string[]
	readonly icon: typeof HomeIcon
}

const WORKSPACE_NAV_ITEMS: readonly WorkspaceNavItem[] = [
	{ to: '/', label: 'Home', chord: 'G H', keywords: ['dashboard', 'overview'], icon: HomeIcon },
	{ to: '/agents', label: 'Agents', chord: 'G A', keywords: ['bots', 'assistants'], icon: BotIcon },
	{
		to: '/members',
		label: 'Members',
		chord: 'G M',
		keywords: ['team', 'invites'],
		icon: UsersIcon,
	},
	{
		to: '/usage',
		label: 'Usage',
		chord: 'G U',
		keywords: ['billing', 'spend', 'byok', 'keys'],
		icon: ReceiptTextIcon,
	},
	{
		to: '/connected-apps',
		label: 'Connected apps',
		chord: 'G C',
		keywords: ['mcp', 'oauth', 'integrations'],
		icon: PlugIcon,
	},
	{
		to: '/account',
		label: 'Account',
		chord: 'G S',
		keywords: ['profile', 'preferences', 'sign out'],
		icon: UserIcon,
	},
] as const

const ADMIN_NAV_ITEM: WorkspaceNavItem = {
	to: '/admin',
	label: 'Admin',
	chord: 'G D',
	keywords: ['platform', 'organizations', 'super admin'],
	icon: ShieldIcon,
}

const ADMIN_WORKSPACE_NAV_ITEMS: readonly WorkspaceNavItem[] = [
	...WORKSPACE_NAV_ITEMS,
	ADMIN_NAV_ITEM,
]
const THEME_KEYWORDS = ['appearance', 'color', 'mode']
const THEME_SYSTEM_KEYWORDS = ['appearance', 'color', 'mode', 'auto']
const SHORTCUTS_KEYWORDS = ['help', 'hotkeys', 'keys']
const DETAILS_KEYWORDS = ['panel', 'activity', 'apps', 'memory']
const PIN_KEYWORDS = ['unpin', 'favorite', 'keep']
const COPY_ID_KEYWORDS = ['id', 'clipboard', 'identifier']

export function CommandPaletteDialog({
	open,
	onOpenChange,
	orgId,
	isPlatformAdmin,
	pathname,
	routeAgentId,
	onOpenShortcuts,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	orgId: string
	isPlatformAdmin: boolean
	pathname: string
	routeAgentId: string | null
	onOpenShortcuts: () => void
}) {
	const navigate = useNavigate()
	const router = useRouter()
	const { toggleSidebar } = useSidebar()
	const { theme, setTheme } = useTheme()
	const showActiveOrg = useShowActiveOrg()
	const pins = usePinnedAgents(orgId)

	const agentsQueryResult = useQuery(agentsQuery(orgId))
	const liveAgents = useAgentsLive(orgId)
	const { data: betterAuthOrgs } = authClient.useListOrganizations()
	const liveOrgs = useOrgsLive()
	const orgs = useMemo(
		() =>
			orderOrgsForSwitcher<{ id: string; name: string; slug: string }>(
				liveOrgs.data.length > 0 ? liveOrgs.data : (betterAuthOrgs ?? []),
				readRecentOrgIds(localStorage),
				orgId,
			),
		[liveOrgs.data, betterAuthOrgs, orgId],
	)

	const recentIds = useMemo(() => readRecentAgentIds(orgId), [orgId])
	const orderedAgents = useMemo(() => {
		const rawAgents =
			liveAgents.data && liveAgents.data.length > 0
				? liveAgents.data
				: (agentsQueryResult.data?.agents ?? [])
		return orderAgentsForSwitcher(rawAgents, recentIds, routeAgentId).map((agent) => {
			const modelLabel = compactModelLabel(agent.modelId)
			return {
				...agent,
				modelLabel,
				keywords: [agent.name, agent.status, modelLabel ?? ''],
			}
		})
	}, [agentsQueryResult.data?.agents, liveAgents.data, recentIds, routeAgentId])

	const currentAgent = useMemo(
		() => (routeAgentId ? (orderedAgents.find((a) => a.id === routeAgentId) ?? null) : null),
		[orderedAgents, routeAgentId],
	)

	const navItems = isPlatformAdmin ? ADMIN_WORKSPACE_NAV_ITEMS : WORKSPACE_NAV_ITEMS

	const runAndClose = (action: () => void) => {
		onOpenChange(false)
		action()
	}

	const openInNewTab = (href: string) => {
		onOpenChange(false)
		window.open(href, '_blank', 'noopener')
	}

	const itemHrefFromTarget = (target: EventTarget | null): string | null => {
		if (!(target instanceof Element)) return null
		return (
			target.closest('[data-slot="command-item"][data-href]')?.getAttribute('data-href') ?? null
		)
	}

	const handleCommandKeyDownCapture = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
		const selected = event.currentTarget.querySelector(
			'[data-slot="command-item"][data-selected="true"][data-href]',
		)
		const href = selected?.getAttribute('data-href')
		if (!href) return
		event.preventDefault()
		event.stopPropagation()
		openInNewTab(href)
	}

	const handleCommandClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
		if (!(event.metaKey || event.ctrlKey)) return
		const href = itemHrefFromTarget(event.target)
		if (!href) return
		event.preventDefault()
		event.stopPropagation()
		openInNewTab(href)
	}

	const handleCommandMouseDownCapture = (event: React.MouseEvent<HTMLDivElement>) => {
		if (event.button !== 1) return
		if (!itemHrefFromTarget(event.target)) return
		event.preventDefault()
	}

	const handleCommandAuxClick = (event: React.MouseEvent<HTMLDivElement>) => {
		if (event.button !== 1) return
		const href = itemHrefFromTarget(event.target)
		if (!href) return
		event.preventDefault()
		event.stopPropagation()
		openInNewTab(href)
	}

	const switchOrg = (organizationId: string, orgName: string) => {
		onOpenChange(false)
		void authClient.organization
			.setActive({ organizationId })
			.then(async ({ error }) => {
				if (error) throw new Error(error.message)
				await showActiveOrg()
				toast.success(`Switched to ${orgName}`)
			})
			.catch((error: unknown) => {
				toast.error(
					(error instanceof Error && error.message) || 'Could not switch the organization.',
				)
			})
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				showCloseButton={false}
				className="top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0 sm:max-w-xl"
			>
				<DialogHeader className="sr-only">
					<DialogTitle>Quick switch &amp; commands</DialogTitle>
					<DialogDescription>
						Jump to an agent, page, organization, or workspace action.
					</DialogDescription>
				</DialogHeader>
				<Command
					onKeyDownCapture={handleCommandKeyDownCapture}
					onClickCapture={handleCommandClickCapture}
					onMouseDownCapture={handleCommandMouseDownCapture}
					onAuxClick={handleCommandAuxClick}
				>
					<CommandInput placeholder="Jump to agent, page, or action…" />
					<CommandList className="max-h-88">
						<CommandEmpty>No matching agents, pages, or commands.</CommandEmpty>

						{orgId ? (
							<CommandGroup heading="Agents">
								{agentsQueryResult.isPending && orderedAgents.length === 0 ? (
									<div className="space-y-1.5 px-2 py-1.5" aria-hidden="true">
										<Skeleton className="h-7 w-full" />
										<Skeleton className="h-7 w-4/5" />
									</div>
								) : orderedAgents.length === 0 ? (
									<CommandItem
										value="Create or view agents"
										data-href={router.buildLocation({ to: '/agents' }).href}
										onSelect={() => runAndClose(() => void navigate({ to: '/agents' }))}
									>
										<BotIcon />
										<span>No agents yet — open Agents</span>
									</CommandItem>
								) : (
									orderedAgents.map((agent) => {
										const { modelLabel } = agent
										return (
											<CommandItem
												key={agent.id}
												value={`${agent.name} ${agent.id}`}
												keywords={agent.keywords}
												data-href={
													router.buildLocation({
														to: '/chat/$agentId',
														params: { agentId: agent.id },
														search: { setup: undefined },
													}).href
												}
												onSelect={() =>
													runAndClose(() => {
														recordRecentAgentId(orgId, agent.id)
														void navigate({
															to: '/chat/$agentId',
															params: { agentId: agent.id },
															search: { setup: undefined },
														})
													})
												}
											>
												<span
													aria-hidden="true"
													className={
														agent.status === 'active'
															? 'size-2 shrink-0 rounded-full bg-emerald-500'
															: 'size-2 shrink-0 rounded-full bg-amber-500/80'
													}
												/>
												<BotIcon className="text-muted-foreground" />
												<span className="min-w-0 truncate font-medium" title={agent.name}>
													{agent.name}
												</span>
												<div className="ml-auto flex shrink-0 items-center gap-1.5">
													{modelLabel ? (
														<span
															className="hidden max-w-36 truncate text-muted-foreground text-xs sm:inline"
															title={modelLabel}
														>
															{modelLabel}
														</span>
													) : null}
													{agent.status === 'suspended' ? (
														<Badge variant="outline" className="text-[11px]">
															Paused
														</Badge>
													) : null}
													{agent.isCurrent ? (
														<Badge variant="secondary" className="text-[11px]">
															Current
														</Badge>
													) : agent.isRecent ? (
														<span className="text-muted-foreground text-[11px]">Recent</span>
													) : null}
												</div>
											</CommandItem>
										)
									})
								)}
							</CommandGroup>
						) : null}

						{routeAgentId ? (
							<>
								<CommandSeparator />
								<CommandGroup
									heading={currentAgent ? `Current agent · ${currentAgent.name}` : 'Current agent'}
								>
									{!pathname.startsWith('/chat/') ? (
										<CommandItem
											value={`Open chat ${currentAgent?.name ?? routeAgentId}`}
											data-href={
												router.buildLocation({
													to: '/chat/$agentId',
													params: { agentId: routeAgentId },
													search: { setup: undefined },
												}).href
											}
											onSelect={() =>
												runAndClose(
													() =>
														void navigate({
															to: '/chat/$agentId',
															params: { agentId: routeAgentId },
															search: { setup: undefined },
														}),
												)
											}
										>
											<MessageSquareIcon />
											<span>Open chat</span>
										</CommandItem>
									) : null}
									{!pathname.startsWith('/workflows/') ? (
										<CommandItem
											value={`Open workflows ${currentAgent?.name ?? routeAgentId}`}
											data-href={
												router.buildLocation({
													to: '/workflows/$agentId',
													params: { agentId: routeAgentId },
												}).href
											}
											onSelect={() =>
												runAndClose(
													() =>
														void navigate({
															to: '/workflows/$agentId',
															params: { agentId: routeAgentId },
														}),
												)
											}
										>
											<WorkflowIcon />
											<span>Open workflows</span>
										</CommandItem>
									) : null}
									{!pathname.startsWith('/settings/') ? (
										<CommandItem
											value={`Open settings ${currentAgent?.name ?? routeAgentId}`}
											data-href={
												router.buildLocation({
													to: '/settings/$agentId',
													params: { agentId: routeAgentId },
												}).href
											}
											onSelect={() =>
												runAndClose(
													() =>
														void navigate({
															to: '/settings/$agentId',
															params: { agentId: routeAgentId },
														}),
												)
											}
										>
											<SettingsIcon />
											<span>Open settings</span>
										</CommandItem>
									) : null}
									{pathname.startsWith('/chat/') ? (
										<>
											<CommandItem
												value={`Search conversation ${currentAgent?.name ?? routeAgentId}`}
												onSelect={() => runAndClose(() => requestAgentAction('search'))}
											>
												<SearchIcon />
												<span>Search conversation</span>
												<CommandShortcut>⌘K</CommandShortcut>
											</CommandItem>
											<CommandItem
												value={`Agent details ${currentAgent?.name ?? routeAgentId}`}
												keywords={DETAILS_KEYWORDS}
												onSelect={() => runAndClose(() => requestAgentAction('details'))}
											>
												<PanelRightIcon />
												<span>Details</span>
												<CommandShortcut>⌘.</CommandShortcut>
											</CommandItem>
										</>
									) : null}
									<CommandItem
										value={`Pin to sidebar ${currentAgent?.name ?? routeAgentId}`}
										keywords={PIN_KEYWORDS}
										onSelect={() => runAndClose(() => pins.toggle(routeAgentId))}
									>
										{pins.ids.includes(routeAgentId) ? <PinOffIcon /> : <PinIcon />}
										<span>
											{pins.ids.includes(routeAgentId) ? 'Unpin from sidebar' : 'Pin to sidebar'}
										</span>
									</CommandItem>
									<CommandItem
										value={`Copy agent ID ${currentAgent?.name ?? routeAgentId}`}
										keywords={COPY_ID_KEYWORDS}
										onSelect={() =>
											runAndClose(() => {
												void navigator.clipboard
													.writeText(routeAgentId)
													.then(() => toast.success('Copied agent ID'))
													.catch(() => toast.error('Could not copy agent ID.'))
											})
										}
									>
										<CopyIcon />
										<span>Copy agent ID</span>
									</CommandItem>
								</CommandGroup>
							</>
						) : null}

						<CommandSeparator />
						<CommandGroup heading="Navigate">
							{navItems.map((item) => (
								<CommandItem
									key={item.to}
									value={item.label}
									keywords={[...item.keywords]}
									data-href={router.buildLocation({ to: item.to }).href}
									onSelect={() => runAndClose(() => void navigate({ to: item.to }))}
								>
									<item.icon />
									<span>{item.label}</span>
									<CommandShortcut>{item.chord}</CommandShortcut>
								</CommandItem>
							))}
						</CommandGroup>

						{orgs.length > 1 ? (
							<>
								<CommandSeparator />
								<CommandGroup heading="Switch organization">
									{orgs.map((org) => (
										<CommandItem
											key={org.id}
											value={`Switch organization ${org.name}`}
											keywords={['org', 'workspace', org.slug]}
											data-checked={org.id === orgId}
											onSelect={() => {
												if (org.id === orgId) {
													onOpenChange(false)
													return
												}
												switchOrg(org.id, org.name)
											}}
										>
											<Building2Icon />
											<span className="truncate" title={org.name}>
												{org.name}
											</span>
											{org.id === orgId ? (
												<Badge variant="secondary" className="ml-auto text-[11px]">
													Active
												</Badge>
											) : null}
										</CommandItem>
									))}
								</CommandGroup>
							</>
						) : null}

						<CommandSeparator />
						<CommandGroup heading="Actions">
							<CommandItem value="Toggle sidebar" onSelect={() => runAndClose(toggleSidebar)}>
								<PanelLeftIcon />
								<span>Toggle sidebar</span>
								<CommandShortcut>⌘B</CommandShortcut>
							</CommandItem>
							<CommandItem
								value="Theme: Light"
								keywords={THEME_KEYWORDS}
								data-checked={theme === 'light'}
								onSelect={() => runAndClose(() => setTheme('light'))}
							>
								<SunIcon />
								<span>Theme: Light</span>
							</CommandItem>
							<CommandItem
								value="Theme: Dark"
								keywords={THEME_KEYWORDS}
								data-checked={theme === 'dark'}
								onSelect={() => runAndClose(() => setTheme('dark'))}
							>
								<MoonIcon />
								<span>Theme: Dark</span>
							</CommandItem>
							<CommandItem
								value="Theme: System"
								keywords={THEME_SYSTEM_KEYWORDS}
								data-checked={theme === 'system'}
								onSelect={() => runAndClose(() => setTheme('system'))}
							>
								<MonitorIcon />
								<span>Theme: System</span>
							</CommandItem>
							<CommandItem
								value="Keyboard shortcuts"
								keywords={SHORTCUTS_KEYWORDS}
								onSelect={onOpenShortcuts}
							>
								<KeyboardIcon />
								<span>Keyboard shortcuts</span>
								<CommandShortcut>?</CommandShortcut>
							</CommandItem>
						</CommandGroup>
					</CommandList>
					<div className="flex items-center justify-between border-t px-3 py-1.5 text-muted-foreground text-xs">
						<span>↑↓ navigate · ↵ select · ⌘↵ new tab · Esc close</span>
						<KbdGroup>
							<Kbd>⌘J</Kbd>
						</KbdGroup>
					</div>
				</Command>
			</DialogContent>
		</Dialog>
	)
}
