import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { LoginForm } from '@/components/login-form'
import { getSignInConfig } from '@/lib/auth-config'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/sign-in')({
	head: () => ({ meta: [{ title: 'Sign in · Hare' }] }),
	// The native app's authorization lands here with a signed query (client_id, sig, ...); it is kept
	// as-is so the sign-in can carry it on.
	validateSearch: (search: Record<string, unknown>) => ({
		...search,
		error: typeof search.error === 'string' ? search.error : undefined,
	}),
	beforeLoad: async ({ search }) => {
		if (!('client_id' in search)) {
			const session = await getSession().catch(() => null)
			if (session) throw redirect({ to: '/' })
		}
	},
	loader: () => getSignInConfig(),
	component: SignIn,
})

// shadcn block login-03 layout.
function SignIn() {
	const { error } = Route.useSearch()
	const config = Route.useLoaderData()
	return (
		<div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
			<div className="flex w-full max-w-sm flex-col gap-6">
				<LoginForm
					error={error}
					githubConfigured={config.githubConfigured}
					appleConfigured={config.appleConfigured}
					emailPasswordEnabled={config.emailPasswordEnabled}
					emailLinkEnabled={config.emailLinkEnabled}
					emailLinkMinutes={config.emailLinkMinutes}
				/>
				<nav
					aria-label="Legal and help"
					className="flex items-center justify-center gap-4 text-sm text-muted-foreground"
				>
					<Link to="/privacy" className="underline underline-offset-4 hover:text-foreground">
						Privacy Policy
					</Link>
					<Link to="/support" className="underline underline-offset-4 hover:text-foreground">
						Support
					</Link>
				</nav>
			</div>
		</div>
	)
}
