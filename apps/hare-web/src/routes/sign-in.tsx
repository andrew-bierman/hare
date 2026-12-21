import { createFileRoute, redirect } from '@tanstack/react-router'
import { LoginForm } from '@/components/login-form'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/sign-in')({
	validateSearch: (search: Record<string, unknown>) => ({
		error: typeof search.error === 'string' ? search.error : undefined,
	}),
	beforeLoad: async () => {
		if (await getSession()) throw redirect({ to: '/' })
	},
	component: SignIn,
})

// shadcn block login-03 layout.
function SignIn() {
	const { error } = Route.useSearch()
	return (
		<div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
			<div className="flex w-full max-w-sm flex-col gap-6">
				<LoginForm error={error} />
			</div>
		</div>
	)
}
