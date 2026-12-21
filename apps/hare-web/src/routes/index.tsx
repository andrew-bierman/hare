import { createFileRoute } from '@tanstack/react-router'
import { AgentsPage } from '@/components/agents-page'
import { AppShell } from '@/components/app-shell'
import { LandingPage } from '@/components/landing-page'
import { getLandingData } from '@/lib/landing'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/')({
	beforeLoad: async () => ({ session: await getSession() }),
	loader: async ({ context }) => {
		if (context.session) return null
		return getLandingData()
	},
	component: HomeRoute,
})

function HomeRoute() {
	const { session } = Route.useRouteContext()
	const landing = Route.useLoaderData()

	if (session) {
		return (
			<AppShell user={session.user}>
				<AgentsPage />
			</AppShell>
		)
	}

	return <LandingPage data={landing ?? { launched: false }} />
}
