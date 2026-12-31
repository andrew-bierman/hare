// shadcn block sidebar-07: org switcher in the header, navigation, the user in the footer.
import { Link, useLocation } from '@tanstack/react-router'
import { BotIcon, HomeIcon, SearchIcon } from 'lucide-react'
import * as React from 'react'
import { useCommandPalette } from '@/components/command-palette'
import { NavUser } from '@/components/nav-user'
import { OrgSwitcher } from '@/components/org-switcher'
import { PinnedAgents } from '@/components/pinned-agents'
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarRail,
	useSidebar,
} from '@/components/ui/sidebar'

// The sidebar is for getting to agents. The organization's pages are in the organization menu, and the
// member's own (and the platform console) in the account menu.
const items = [
	{ title: 'Home', to: '/', icon: HomeIcon },
	{ title: 'Agents', to: '/agents', icon: BotIcon },
] as const

export const AppSidebar = React.memo(function AppSidebar({
	user,
	orgId,
	isPlatformAdmin = false,
	...props
}: React.ComponentProps<typeof Sidebar> & {
	user: { name: string; email: string; image?: string | null }
	orgId: string
	isPlatformAdmin?: boolean
}) {
	const pathname = useLocation({ select: (location) => location.pathname })
	const { openCommandPalette, preloadCommandPalette } = useCommandPalette()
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
								tooltip="Search (⌘J)"
								aria-keyshortcuts="Meta+J Control+J"
								onMouseEnter={preloadCommandPalette}
								onFocus={preloadCommandPalette}
								onClick={openCommandPalette}
							>
								<SearchIcon aria-hidden="true" className="text-muted-foreground" />
								<span className="truncate">Search</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarGroup>
				<SidebarGroup>
					<SidebarMenu>
						{items.map((item) => (
							<SidebarMenuItem key={item.title}>
								<SidebarMenuButton
									asChild
									tooltip={item.title}
									isActive={
										item.to === '/'
											? pathname === '/'
											: /^\/(agents$|chat\/|workflows\/|settings\/)/.test(pathname)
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
				{orgId ? <PinnedAgents orgId={orgId} /> : null}
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} isPlatformAdmin={isPlatformAdmin} />
			</SidebarFooter>
			<SidebarRail />
		</Sidebar>
	)
})
