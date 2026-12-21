// shadcn block sidebar-07: org switcher in the header, navigation, the user in the footer.
import { Link, useLocation } from '@tanstack/react-router'
import { BotIcon, ReceiptTextIcon, ShieldIcon, UsersIcon } from 'lucide-react'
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

const nav = [
	{ title: 'Agents', to: '/', icon: BotIcon },
	{ title: 'Members', to: '/members', icon: UsersIcon },
	{ title: 'Usage', to: '/usage', icon: ReceiptTextIcon },
] as const

export function AppSidebar({
	user,
	isPlatformAdmin = false,
	...props
}: React.ComponentProps<typeof Sidebar> & {
	user: { name: string; email: string; image?: string | null }
	isPlatformAdmin?: boolean
}) {
	const pathname = useLocation({ select: (location) => location.pathname })
	const items = isPlatformAdmin
		? [...nav, { title: 'Admin', to: '/admin' as const, icon: ShieldIcon }]
		: nav
	return (
		<Sidebar collapsible="icon" {...props}>
			<SidebarHeader>
				<OrgSwitcher />
			</SidebarHeader>
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupLabel>Platform</SidebarGroupLabel>
					<SidebarMenu>
						{items.map((item) => (
							<SidebarMenuItem key={item.title}>
								<SidebarMenuButton
									asChild
									tooltip={item.title}
									isActive={
										item.to === '/'
											? pathname === '/' || pathname.startsWith('/chat/')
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
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>
			<SidebarRail />
		</Sidebar>
	)
}
