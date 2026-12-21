import { createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { OrgSwitcher } from '@/components/org-switcher'
import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth-client'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/')({
	beforeLoad: async () => {
		const session = await getSession()
		if (!session) throw redirect({ to: '/sign-in', search: { error: undefined } })
		return { session }
	},
	component: Home,
})

function Home() {
	const { session } = Route.useRouteContext()
	const router = useRouter()

	async function signOut() {
		await authClient.signOut()
		await router.invalidate()
	}

	return (
		<main className="flex min-h-svh flex-col gap-6 p-6">
			<header className="flex items-center justify-between gap-4">
				<div className="flex items-center gap-4">
					<h1 className="font-heading text-2xl font-medium">Hare</h1>
					<OrgSwitcher />
				</div>
				<div className="flex items-center gap-4">
					<span className="text-sm text-muted-foreground">{session.user.name}</span>
					<Button variant="ghost" onClick={signOut}>
						Sign out
					</Button>
				</div>
			</header>
		</main>
	)
}
