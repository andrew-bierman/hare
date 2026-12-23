import { createFileRoute } from '@tanstack/react-router'
import { LinkedAccounts } from '@/components/linked-accounts'
import { SiteHeader } from '@/components/site-header'
import { getSignInConfig } from '@/lib/auth-config'

export const Route = createFileRoute('/_app/account')({
	loader: () => getSignInConfig(),
	component: AccountPage,
})

function AccountPage() {
	const config = Route.useLoaderData()
	// appleConfigured is computed by the server; tolerate an older server response without the flag.
	const appleConfigured = (config as { appleConfigured?: boolean }).appleConfigured === true
	return (
		<>
			<SiteHeader title="Account" />
			<div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 md:p-6">
				<div className="space-y-1">
					<h2 className="text-lg font-medium">Account settings</h2>
					<p className="text-sm text-muted-foreground">
						Manage the sign-in methods linked to your account.
					</p>
				</div>
				<LinkedAccounts
					githubConfigured={config.githubConfigured}
					appleConfigured={appleConfigured}
				/>
			</div>
		</>
	)
}
