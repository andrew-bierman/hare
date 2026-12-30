// Surfaces background post-turn failures (compaction, push, hooks) persisted by HareChat or broadcast live.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
	AlertTriangleIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	CopyIcon,
	XIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { type PostTurnErrorRow, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { formatPostTurnErrorReport } from '@/lib/ops-triage-ux'
import {
	mergePostTurnErrors,
	postTurnErrorFromFrame,
	postTurnErrorLabel,
	visiblePostTurnErrors,
} from '@/lib/post-turn-errors'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

const POST_TURN_ERROR_LIMIT = 10

/** Presentational post-turn error alert with expandable earlier errors and copyable diagnostics. */
export function PostTurnErrorsView({
	visible,
	expanded,
	copied,
	onToggleExpanded,
	onCopy,
	onDismiss,
}: {
	visible: readonly PostTurnErrorRow[]
	expanded: boolean
	copied: boolean
	onToggleExpanded: () => void
	onCopy: () => void
	onDismiss: () => void
}) {
	const latest = visible[0]
	if (!latest) return null
	const earlier = visible.slice(1)

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-2">
			<Alert
				variant="destructive"
				className="has-data-[slot=alert-action]:pr-28 sm:has-data-[slot=alert-action]:pr-40"
			>
				<AlertTriangleIcon />
				<AlertTitle className="flex flex-wrap items-center gap-2">
					<span>Background task failed</span>
					<Badge variant="outline">{postTurnErrorLabel(latest.kind)}</Badge>
					{earlier.length > 0 && (
						<Button
							type="button"
							size="xs"
							variant="ghost"
							className="h-5 px-1.5 font-normal text-xs"
							aria-expanded={expanded}
							onClick={onToggleExpanded}
						>
							{expanded ? (
								<>
									<ChevronUpIcon className="mr-0.5 size-3" />
									Hide {earlier.length} earlier
								</>
							) : (
								<>
									<ChevronDownIcon className="mr-0.5 size-3" />+{earlier.length} more
								</>
							)}
						</Button>
					)}
				</AlertTitle>
				<AlertDescription className="space-y-1.5">
					<div className="space-y-0.5">
						<p className="break-words text-xs">{latest.message}</p>
						<p className="text-muted-foreground text-xs">
							<LocalDateTime value={latest.createdAt} />
						</p>
					</div>
					{expanded && earlier.length > 0 && (
						<ul
							className="space-y-1.5 border-t border-destructive/20 pt-2"
							aria-label="Earlier background failures"
						>
							{earlier.map((row) => (
								<li
									key={`${row.kind}-${row.createdAt}-${row.message}`}
									className="space-y-0.5 text-xs"
								>
									<div className="flex flex-wrap items-center gap-1.5">
										<Badge variant="outline" className="text-[10px]">
											{postTurnErrorLabel(row.kind)}
										</Badge>
										<span className="text-muted-foreground">
											<LocalDateTime value={row.createdAt} />
										</span>
									</div>
									<p className="break-words">{row.message}</p>
								</li>
							))}
						</ul>
					)}
				</AlertDescription>
				<AlertAction className="flex items-center gap-1">
					<Button
						type="button"
						size="xs"
						variant="ghost"
						aria-label="Copy background error"
						onClick={onCopy}
					>
						{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
						<span className="sr-only sm:not-sr-only">{copied ? 'Copied' : 'Copy'}</span>
					</Button>
					<Button
						type="button"
						size="xs"
						variant="ghost"
						aria-label="Dismiss background error notice"
						onClick={onDismiss}
					>
						<XIcon className="size-3.5" /> Dismiss
					</Button>
				</AlertAction>
			</Alert>
		</div>
	)
}

export function PostTurnErrorsNotice() {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const [dismissedBefore, setDismissedBefore] = useState(0)
	const [expanded, setExpanded] = useState(false)
	const { copied, copy } = useCopyFeedback()

	const query = useQuery({
		...callQuery(hare, 'getPostTurnErrors', POST_TURN_ERROR_LIMIT),
		staleTime: 30_000,
	})

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const incoming = postTurnErrorFromFrame(event.data)
			if (!incoming) return
			queryClient.setQueryData<PostTurnErrorRow[]>(
				['hare-chat', hare.agentId, 'getPostTurnErrors', POST_TURN_ERROR_LIMIT],
				(current = []) => mergePostTurnErrors(current, incoming, POST_TURN_ERROR_LIMIT),
			)
		}
		hare.agent.addEventListener('message', onMessage)
		return () => hare.agent.removeEventListener('message', onMessage)
	}, [hare.agent, hare.agentId, queryClient])

	const visible = visiblePostTurnErrors(query.data ?? [], dismissedBefore)
	if (visible.length === 0) return null

	return (
		<PostTurnErrorsView
			visible={visible}
			expanded={expanded}
			copied={copied === true}
			onToggleExpanded={() => setExpanded((prev) => !prev)}
			onCopy={() =>
				void copy(formatPostTurnErrorReport(visible), {
					errorMessage: 'Could not copy error details.',
				})
			}
			onDismiss={() => {
				setExpanded(false)
				setDismissedBefore(Math.max(...visible.map((row) => row.createdAt)))
			}}
		/>
	)
}
