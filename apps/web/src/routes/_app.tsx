import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/app-shell'
import { isPlatformAdminQuery } from '@/lib/admin'
import { sessionQuery } from '@/lib/session'

// The signed-in shell: the dashboard example's SidebarProvider + AppSidebar + SidebarInset.
export const Route = createFileRoute('/_app')({
	beforeLoad: async ({ context }) => {
		const session = await context.queryClient.ensureQueryData(sessionQuery)
		if (!session) throw redirect({ to: '/sign-in', search: { error: undefined } })
		const isPlatformAdmin = await context.queryClient
			.ensureQueryData(isPlatformAdminQuery)
			.catch(() => false)
		return { session, isPlatformAdmin }
	},
	component: AppLayout,
})

function AppLayout() {
	const { session, isPlatformAdmin } = Route.useRouteContext()
	return (
		<AppShell
			user={session.user}
			orgId={session.session.activeOrganizationId ?? ''}
			isPlatformAdmin={isPlatformAdmin}
		>
			<Outlet />
		</AppShell>
	)
}
