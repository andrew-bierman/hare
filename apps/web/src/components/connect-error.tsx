import { Link } from '@tanstack/react-router'
import { TriangleAlertIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
import { describeConnectError } from '@/lib/connect-error'

/** The chat page's fallback body when the connect-token fetch fails, before any socket opens. */
export function ConnectErrorView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
	const view = describeConnectError(error, { dev: import.meta.env.DEV })
	return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<TriangleAlertIcon />
				</EmptyMedia>
				<EmptyTitle>{view.title}</EmptyTitle>
				<EmptyDescription>
					{view.description}
					{view.detail ? <span className="block">{view.detail}</span> : null}
				</EmptyDescription>
			</EmptyHeader>
			{view.action !== 'none' && (
				<EmptyContent>
					{view.action === 'usage' ? (
						<Button asChild>
							<Link to="/usage">View usage</Link>
						</Button>
					) : (
						<Button variant="outline" onClick={onRetry}>
							Try again
						</Button>
					)}
				</EmptyContent>
			)}
		</Empty>
	)
}
