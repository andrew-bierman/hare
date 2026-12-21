import { createFileRoute } from '@tanstack/react-router'
import { AppShell } from '@/components/app-shell'
import { HomeDashboard } from '@/components/home-dashboard'
import { LandingPage } from '@/components/landing-page'
import { getIsPlatformAdmin } from '@/lib/admin'
import { agentsQuery, newAgentOptionsQuery } from '@/lib/agent-queries'
import { getLandingData } from '@/lib/landing'
import { getSession } from '@/lib/session'
import { dailySpendQuery, usageSummaryQuery } from '@/lib/usage'

export const Route = createFileRoute('/')({
	beforeLoad: async () => {
		const session = await getSession()
		return { session, isPlatformAdmin: session ? await getIsPlatformAdmin() : false }
	},
	loader: async ({ context }) => {
		if (context.session) {
			const orgId = context.session.session.activeOrganizationId
			await Promise.all([
				context.queryClient.ensureQueryData(usageSummaryQuery),
				context.queryClient.ensureQueryData(dailySpendQuery),
				...(orgId
					? [
							context.queryClient.ensureQueryData(agentsQuery(orgId)),
							context.queryClient.ensureQueryData(newAgentOptionsQuery(orgId)),
						]
					: []),
			])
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
		return (
			<AppShell user={session.user} isPlatformAdmin={isPlatformAdmin}>
				<HomeDashboard orgId={session.session.activeOrganizationId ?? ''} />
			</AppShell>
		)
	}

	return <LandingPage data={landing ?? { launched: false }} />
}
