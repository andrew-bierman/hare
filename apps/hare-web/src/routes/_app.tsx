import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/app-shell'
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
		<AppShell user={session.user}>
			<Outlet />
		</AppShell>
	)
}
