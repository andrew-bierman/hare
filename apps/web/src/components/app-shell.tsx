import type * as React from 'react'
import { AppSidebar } from '@/components/app-sidebar'
import { ActiveCallBar } from '@/components/voice-call'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'

export function AppShell({
	user,
	isPlatformAdmin,
	children,
}: {
	user: { name: string; email: string; image?: string | null }
	isPlatformAdmin: boolean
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
			<AppSidebar user={user} isPlatformAdmin={isPlatformAdmin} variant="inset" />
			<SidebarInset>
				<ActiveCallBar />
				{children}
			</SidebarInset>
		</SidebarProvider>
	)
}
