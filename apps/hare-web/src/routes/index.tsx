import { createFileRoute } from '@tanstack/react-router'
import { AgentsPage } from '@/components/agents-page'
import { AppShell } from '@/components/app-shell'
import { LandingPage } from '@/components/landing-page'
import { getIsPlatformAdmin } from '@/lib/admin'
import { getLandingData } from '@/lib/landing'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/')({
	beforeLoad: async () => {
		const session = await getSession()
		return { session, isPlatformAdmin: session ? await getIsPlatformAdmin() : false }
	},
	loader: async ({ context }) => {
		if (context.session) return null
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
				<AgentsPage />
			</AppShell>
		)
	}

	return <LandingPage data={landing ?? { launched: false }} />
}
