import type * as React from 'react'
import { AppSidebar } from '@/components/app-sidebar'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'

export function AppShell({
	user,
	children,
}: {
	user: { name: string; email: string; image?: string | null }
	children: React.ReactNode
}) {
	return (
		<SidebarProvider
			style={
				{
					'--sidebar-width': 'calc(var(--spacing) * 72)',
					'--header-height': 'calc(var(--spacing) * 12)',
				} as React.CSSProperties
			}
		>
			<AppSidebar user={user} variant="inset" />
			<SidebarInset>{children}</SidebarInset>
		</SidebarProvider>
	)
}
