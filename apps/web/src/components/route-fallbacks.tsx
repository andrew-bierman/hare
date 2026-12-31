import { type ErrorComponentProps, Link, useRouter } from '@tanstack/react-router'
import { FileQuestionIcon, TriangleAlertIcon } from 'lucide-react'
import { Component, type ReactNode, useEffect, useSyncExternalStore } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import {
	handleStaleDeployError,
	isStaleReloadBlocked,
	reloadApp,
	subscribeStaleReloadBlocked,
} from '@/lib/app-version-client'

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

	if (isStaleDeployError(error)) {
		return <StaleUpdateFallback />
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
						<p className="mt-2 max-w-full wrap-anywhere rounded-md bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">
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

export function StaleUpdateFallback() {
	const blocked = useSyncExternalStore(
		subscribeStaleReloadBlocked,
		isStaleReloadBlocked,
		() => false,
	)

	useEffect(() => {
		handleStaleDeployError()
	}, [])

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

interface SectionErrorBoundaryProps {
	title: string
	onReset?: () => void
	children: ReactNode
}

interface SectionErrorBoundaryState {
	error: Error | null
}

/** Isolates optional async sections (e.g. Durable Object socket providers) so failures stay inline. */
export class SectionErrorBoundary extends Component<
	SectionErrorBoundaryProps,
	SectionErrorBoundaryState
> {
	override state: SectionErrorBoundaryState = { error: null }

	static getDerivedStateFromError(error: unknown): SectionErrorBoundaryState {
		return { error: error instanceof Error ? error : new Error(String(error)) }
	}

	override render() {
		if (!this.state.error) return this.props.children
		return (
			<Alert variant="destructive">
				<TriangleAlertIcon />
				<AlertTitle>{this.props.title}</AlertTitle>
				<AlertDescription className="flex flex-col items-start gap-2">
					<span>Something went wrong. Try again.</span>
					{this.state.error.message && (
						<details className="max-w-full">
							<summary className="cursor-pointer text-xs">Details</summary>
							<p className="mt-1 text-xs wrap-anywhere">{this.state.error.message}</p>
						</details>
					)}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							this.props.onReset?.()
							this.setState({ error: null })
						}}
					>
						Try again
					</Button>
				</AlertDescription>
			</Alert>
		)
	}
}
