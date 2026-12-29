import { createFileRoute } from '@tanstack/react-router'
import { AppShell } from '@/components/app-shell'
import { HomeDashboard } from '@/components/home-dashboard'
import { LandingPage } from '@/components/landing-page'
import { activityQuery } from '@/lib/activity'
import { isPlatformAdminQuery } from '@/lib/admin'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { getLandingData } from '@/lib/landing'
import { sessionQuery } from '@/lib/session'
import { dailySpendQuery, usageSummaryQuery } from '@/lib/usage'

export const Route = createFileRoute('/')({
	beforeLoad: async ({ context }) => {
		const session = await context.queryClient.ensureQueryData(sessionQuery)
		const isPlatformAdmin = session
			? await context.queryClient.ensureQueryData(isPlatformAdminQuery).catch(() => false)
			: false
		return { session, isPlatformAdmin }
	},
	loader: async ({ context }) => {
		if (context.session) {
			const orgId = context.session.session.activeOrganizationId
			if (orgId) {
				await Promise.all([
					// Prefetched, not ensured: Home still opens when activity cannot be read.
					context.queryClient.prefetchQuery(activityQuery(orgId, 7)),
					context.queryClient.ensureQueryData(usageSummaryQuery(orgId)),
					context.queryClient.ensureQueryData(dailySpendQuery(orgId)),
					context.queryClient.ensureQueryData(agentsQuery(orgId)),
					context.queryClient.ensureQueryData(newAgentOptionsQuery(orgId)),
				])
			}
			return null
		}
		return getLandingData()
	},
	component: HomeRoute,
})

function HomeRoute() {
	const { session, isPlatformAdmin } = Route.useRouteContext()
	const landing = Route.useLoaderData()

	if (session) {
		const orgId = session.session.activeOrganizationId ?? ''
		return (
			<AppShell user={session.user} orgId={orgId} isPlatformAdmin={isPlatformAdmin}>
				<HomeDashboard orgId={orgId} />
			</AppShell>
		)
	}

	return <LandingPage data={landing ?? { launched: false }} />
}
