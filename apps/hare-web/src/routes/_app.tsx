import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/app-shell'
import { VoiceCallProvider } from '@/components/voice-call'
import { getIsPlatformAdmin } from '@/lib/admin'
import { getSession } from '@/lib/session'

// The signed-in shell: the dashboard example's SidebarProvider + AppSidebar + SidebarInset.
export const Route = createFileRoute('/_app')({
	beforeLoad: async () => {
		const session = await getSession()
		if (!session) throw redirect({ to: '/sign-in', search: { error: undefined } })
		const isPlatformAdmin = await getIsPlatformAdmin()
		return { session, isPlatformAdmin }
	},
	component: AppLayout,
})

function AppLayout() {
	const { session, isPlatformAdmin } = Route.useRouteContext()
	return (
		<VoiceCallProvider>
			<AppShell user={session.user} isPlatformAdmin={isPlatformAdmin}>
				<Outlet />
			</AppShell>
		</VoiceCallProvider>
	)
}
