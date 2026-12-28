import { createFileRoute, type ErrorComponentProps, useRouter } from '@tanstack/react-router'
import { TriangleAlertIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LinkedAccounts } from '@/components/linked-accounts'
import { StaleUpdateFallback } from '@/components/route-fallbacks'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
import { isStaleDeployError } from '@/lib/app-version'
import { handleStaleDeployError } from '@/lib/app-version-client'
import { getSignInConfig } from '@/lib/auth-config'

export const Route = createFileRoute('/_app/account')({
	loader: () => getSignInConfig(),
	component: AccountPage,
	errorComponent: AccountError,
})

function AccountPage() {
	const config = Route.useLoaderData()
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
					appleConfigured={config.appleConfigured}
				/>
			</div>
		</>
	)
}

function AccountError({ error, reset }: ErrorComponentProps) {
	const router = useRouter()
	const stale = isStaleDeployError(error)
	const [reloadBlocked, setReloadBlocked] = useState(false)

	useEffect(() => {
		if (!stale) return
		if (!handleStaleDeployError()) setReloadBlocked(true)
	}, [stale])

	if (stale) {
		return (
			<>
				<SiteHeader title="Account" />
				<StaleUpdateFallback blocked={reloadBlocked} />
			</>
		)
	}

	const message = error instanceof Error ? error.message : String(error)

	return (
		<>
			<SiteHeader title="Account" />
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<TriangleAlertIcon />
					</EmptyMedia>
					<EmptyTitle>Could not load account settings</EmptyTitle>
					<EmptyDescription>
						{import.meta.env.DEV && message ? message : 'Try again in a moment.'}
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button
						onClick={() => {
							void router.invalidate()
							reset()
						}}
					>
						Try again
					</Button>
				</EmptyContent>
			</Empty>
		</>
	)
}
