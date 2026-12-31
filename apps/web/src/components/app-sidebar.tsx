// shadcn block sidebar-07: org switcher in the header, navigation, the user in the footer.
import { Link, useLocation } from '@tanstack/react-router'
import {
	BotIcon,
	HomeIcon,
	PlugIcon,
	ReceiptTextIcon,
	SearchIcon,
	ShieldIcon,
	UsersIcon,
} from 'lucide-react'
import * as React from 'react'
import { useCommandPalette } from '@/components/command-palette'
import { NavUser } from '@/components/nav-user'
import { OrgSwitcher } from '@/components/org-switcher'
import { Kbd } from '@/components/ui/kbd'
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
	useSidebar,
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
		],
	},
] as const
const platformGroup = {
	label: 'Hare platform',
	items: [{ title: 'Admin', to: '/admin', icon: ShieldIcon }],
} as const
const adminGroups = [...groups, platformGroup] as const

export const AppSidebar = React.memo(function AppSidebar({
	user,
	isPlatformAdmin = false,
	...props
}: React.ComponentProps<typeof Sidebar> & {
	user: { name: string; email: string; image?: string | null }
	isPlatformAdmin?: boolean
}) {
	const pathname = useLocation({ select: (location) => location.pathname })
	const { openCommandPalette, preloadCommandPalette } = useCommandPalette()
	const visible = isPlatformAdmin ? adminGroups : groups
	const { setOpenMobile } = useSidebar()
	// The phone sidebar is an overlay: leave it once it has taken you somewhere.
	React.useEffect(() => {
		if (pathname) setOpenMobile(false)
	}, [pathname, setOpenMobile])
	return (
		<Sidebar collapsible="icon" {...props}>
			<SidebarHeader>
				<OrgSwitcher />
			</SidebarHeader>
			<SidebarContent>
				<SidebarGroup className="pb-0">
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton
								type="button"
								variant="outline"
								tooltip="Quick switch (⌘J)"
								aria-keyshortcuts="Meta+J Control+J"
								onMouseEnter={preloadCommandPalette}
								onFocus={preloadCommandPalette}
								onClick={openCommandPalette}
							>
								<SearchIcon aria-hidden="true" className="text-muted-foreground" />
								<span className="truncate">Quick switch</span>
								<Kbd aria-hidden="true" className="ml-auto group-data-[collapsible=icon]:hidden">
									⌘J
								</Kbd>
							</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarGroup>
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
													? /^\/(agents$|chat\/|workflows\/)/.test(pathname)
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
})
