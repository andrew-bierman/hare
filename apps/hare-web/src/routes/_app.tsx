import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import type * as React from 'react'
import { AppSidebar } from '@/components/app-sidebar'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { getSession } from '@/lib/session'

// The signed-in shell: the dashboard example's SidebarProvider + AppSidebar + SidebarInset.
export const Route = createFileRoute('/_app')({
	beforeLoad: async () => {
		const session = await getSession()
		if (!session) throw redirect({ to: '/sign-in', search: { error: undefined } })
		return { session }
	},
	component: AppLayout,
})

function AppLayout() {
	const { session } = Route.useRouteContext()
	return (
		<SidebarProvider
			style={
				{
					'--sidebar-width': 'calc(var(--spacing) * 72)',
					'--header-height': 'calc(var(--spacing) * 12)',
				} as React.CSSProperties
			}
		>
			<AppSidebar user={session.user} variant="inset" />
			<SidebarInset>
				<Outlet />
			</SidebarInset>
		</SidebarProvider>
	)
}
