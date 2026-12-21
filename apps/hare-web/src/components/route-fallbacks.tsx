import { type ErrorComponentProps, Link, useRouter } from '@tanstack/react-router'
import { FileQuestionIcon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import { isStaleDeployError } from '@/lib/app-version'
import { handleStaleDeployError, reloadApp } from '@/lib/app-version-client'

export function NotFoundPage() {
	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background p-6">
			<Empty className="max-w-md flex-none">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<FileQuestionIcon />
					</EmptyMedia>
					<EmptyTitle className="text-lg">Page not found</EmptyTitle>
					<EmptyDescription>
						The page you&apos;re looking for doesn&apos;t exist or has been moved.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button asChild>
						<Link to="/">Go home</Link>
					</Button>
				</EmptyContent>
			</Empty>
		</div>
	)
}

export function ErrorPage({ error, reset }: ErrorComponentProps) {
	const router = useRouter()
	const stale = isStaleDeployError(error)
	const [reloadBlocked, setReloadBlocked] = useState(false)

	useEffect(() => {
		if (!stale) return
		const reloaded = handleStaleDeployError()
		if (!reloaded) setReloadBlocked(true)
	}, [stale])

	if (stale) {
		return <StaleUpdateFallback blocked={reloadBlocked} />
	}

	const message = error instanceof Error ? error.message : String(error)

	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background p-6">
			<Empty className="max-w-md flex-none">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<TriangleAlertIcon />
					</EmptyMedia>
					<EmptyTitle className="text-lg">Unable to load this page</EmptyTitle>
					<EmptyDescription>
						Something got in the way on our side. Try again or head back home.
					</EmptyDescription>
					{import.meta.env.DEV && message ? (
						<p className="mt-2 max-w-sm break-words rounded-md bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">
							{message}
						</p>
					) : null}
				</EmptyHeader>
				<EmptyContent className="flex-row justify-center">
					<Button
						onClick={() => {
							void router.invalidate()
							reset()
						}}
					>
						Try again
					</Button>
					<Button variant="outline" asChild>
						<Link to="/">Go home</Link>
					</Button>
				</EmptyContent>
			</Empty>
		</div>
	)
}

export function StaleUpdateFallback({ blocked }: { blocked: boolean }) {
	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background p-6">
			<Empty className="max-w-md flex-none">
				<EmptyHeader>
					{blocked ? null : <Spinner className="size-6 text-muted-foreground" />}
					<EmptyTitle className="text-lg">
						{blocked ? 'A new version of Hare is available' : 'Updating Hare…'}
					</EmptyTitle>
					<EmptyDescription>
						{blocked
							? 'Reload to pick up the latest version.'
							: 'Reloading to pick up the latest version.'}
					</EmptyDescription>
				</EmptyHeader>
				{blocked ? (
					<EmptyContent>
						<Button onClick={() => reloadApp()}>Reload</Button>
					</EmptyContent>
				) : null}
			</Empty>
		</div>
	)
}

export function PendingPage() {
	return (
		<div className="flex min-h-[50svh] flex-1 items-center justify-center p-6">
			<Spinner className="size-6 text-muted-foreground" />
		</div>
	)
}
