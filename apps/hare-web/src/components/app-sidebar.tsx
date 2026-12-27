// shadcn block sidebar-07: org switcher in the header, navigation, the user in the footer.
import { Link, useLocation } from '@tanstack/react-router'
import {
	BotIcon,
	HomeIcon,
	PlugIcon,
	ReceiptTextIcon,
	SettingsIcon,
	ShieldIcon,
	UsersIcon,
} from 'lucide-react'
import type * as React from 'react'
import { NavUser } from '@/components/nav-user'
import { OrgSwitcher } from '@/components/org-switcher'
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarRail,
} from '@/components/ui/sidebar'

// Three groups so "org owner" and "hare super admin" can't be confused: home and the workspace's
// agents, the organization's own settings (any org), and the hare platform console (super admins only).
const groups = [
	{
		label: null,
		items: [
			{ title: 'Home', to: '/', icon: HomeIcon },
			{ title: 'Agents', to: '/agents', icon: BotIcon },
		],
	},
	{
		label: 'Organization',
		items: [
			{ title: 'Members', to: '/members', icon: UsersIcon },
			{ title: 'Usage', to: '/usage', icon: ReceiptTextIcon },
			{ title: 'Connected apps', to: '/connected-apps', icon: PlugIcon },
			{ title: 'Settings', to: '/settings', icon: SettingsIcon },
		],
	},
] as const
const platformGroup = {
	label: 'Hare platform',
	items: [{ title: 'Admin', to: '/admin', icon: ShieldIcon }],
} as const

export function AppSidebar({
	user,
	isPlatformAdmin = false,
	...props
}: React.ComponentProps<typeof Sidebar> & {
	user: { name: string; email: string; image?: string | null }
	isPlatformAdmin?: boolean
}) {
	const pathname = useLocation({ select: (location) => location.pathname })
	const visible = isPlatformAdmin ? [...groups, platformGroup] : groups
	return (
		<Sidebar collapsible="icon" {...props}>
			<SidebarHeader>
				<OrgSwitcher />
			</SidebarHeader>
			<SidebarContent>
				{visible.map((group) => (
					<SidebarGroup key={group.label ?? 'main'}>
						{group.label && <SidebarGroupLabel>{group.label}</SidebarGroupLabel>}
						<SidebarMenu>
							{group.items.map((item) => (
								<SidebarMenuItem key={item.title}>
									<SidebarMenuButton
										asChild
										tooltip={item.title}
										isActive={
											item.to === '/'
												? pathname === '/'
												: item.to === '/agents'
													? pathname === '/agents' || pathname.startsWith('/chat/')
													: pathname.startsWith(item.to)
										}
									>
										<Link to={item.to}>
											<item.icon />
											<span>{item.title}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</SidebarGroup>
				))}
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>
			<SidebarRail />
		</Sidebar>
	)
}
