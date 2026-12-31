import type * as React from 'react'
import { AppSidebar } from '@/components/app-sidebar'
import { CommandPaletteProvider } from '@/components/command-palette'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { ActiveCallBar } from '@/components/voice-call'
import { getSidebarOpen } from '@/lib/sidebar-state'

export function AppShell({
	user,
	orgId = '',
	isPlatformAdmin,
	children,
}: {
	user: { name: string; email: string; image?: string | null }
	orgId?: string
	isPlatformAdmin: boolean
	children: React.ReactNode
}) {
	return (
		<SidebarProvider
			defaultOpen={getSidebarOpen()}
			style={
				{
					'--sidebar-width': 'calc(var(--spacing) * 72)',
					'--header-height': 'calc(var(--spacing) * 12)',
				} as React.CSSProperties
			}
		>
			<CommandPaletteProvider orgId={orgId} isPlatformAdmin={isPlatformAdmin}>
				<AppSidebar orgId={orgId} user={user} isPlatformAdmin={isPlatformAdmin} variant="inset" />
				<SidebarInset>
					<ActiveCallBar />
					{children}
				</SidebarInset>
			</CommandPaletteProvider>
		</SidebarProvider>
	)
}
