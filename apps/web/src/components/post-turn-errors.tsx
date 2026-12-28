// Surfaces background post-turn failures (compaction, push, hooks) persisted by HareChat or broadcast live.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangleIcon, XIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { type PostTurnErrorRow, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import {
	mergePostTurnErrors,
	postTurnErrorFromFrame,
	postTurnErrorLabel,
	visiblePostTurnErrors,
} from '@/lib/post-turn-errors'

const POST_TURN_ERROR_LIMIT = 10

export function PostTurnErrorsNotice() {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const [dismissedBefore, setDismissedBefore] = useState(0)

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
	const latest = visible[0]
	if (!latest) return null

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-2">
			<Alert variant="destructive">
				<AlertTriangleIcon />
				<AlertTitle className="flex flex-wrap items-center gap-2">
					<span>Background task failed</span>
					<Badge variant="outline">{postTurnErrorLabel(latest.kind)}</Badge>
					{visible.length > 1 && (
						<span className="font-normal text-muted-foreground text-xs">
							+{visible.length - 1} more
						</span>
					)}
				</AlertTitle>
				<AlertDescription className="space-y-1">
					<p className="break-words text-xs">{latest.message}</p>
					<p className="text-muted-foreground text-xs">
						<LocalDateTime value={latest.createdAt} />
					</p>
				</AlertDescription>
				<AlertAction>
					<Button
						size="xs"
						variant="ghost"
						aria-label="Dismiss background error notice"
						onClick={() => setDismissedBefore(Math.max(...visible.map((row) => row.createdAt)))}
					>
						<XIcon className="size-3.5" /> Dismiss
					</Button>
				</AlertAction>
			</Alert>
		</div>
	)
}
