// Surfaces background post-turn failures (compaction, push, hooks) persisted by HareChat or broadcast live.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { InfoIcon, XIcon } from 'lucide-react'
import { useEffect } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { type PostTurnErrorKind, type PostTurnErrorRow, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import {
	isPostTurnErrorsClearedFrame,
	latestPostTurnErrors,
	mergePostTurnErrors,
	postTurnErrorFromFrame,
	postTurnErrorText,
} from '@/lib/post-turn-errors'

const POST_TURN_ERROR_LIMIT = 10

export function PostTurnErrorsNotice() {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const { queryKey, ...options } = callQuery(hare, 'getPostTurnErrors', POST_TURN_ERROR_LIMIT)
	const query = useQuery({ queryKey, ...options, staleTime: 30_000 })

	useEffect(() => {
		const key = ['hare-chat', hare.agentId, 'getPostTurnErrors', POST_TURN_ERROR_LIMIT]
		const onMessage = (event: MessageEvent) => {
			if (isPostTurnErrorsClearedFrame(event.data)) {
				void queryClient.invalidateQueries({ queryKey: key })
				return
			}
			const incoming = postTurnErrorFromFrame(event.data)
			if (!incoming) return
			queryClient.setQueryData<PostTurnErrorRow[]>(key, (current = []) =>
				mergePostTurnErrors(current, incoming, POST_TURN_ERROR_LIMIT),
			)
		}
		hare.agent.addEventListener('message', onMessage)
		return () => hare.agent.removeEventListener('message', onMessage)
	}, [hare.agent, hare.agentId, queryClient])

	const errors = latestPostTurnErrors(query.data ?? [])
	const newest = errors[0]
	if (!newest) return null

	const dismiss = async (upTo: number, kind?: PostTurnErrorKind) => {
		queryClient.setQueryData<PostTurnErrorRow[]>(queryKey, (current = []) =>
			current.filter((row) => row.createdAt > upTo || (kind && row.kind !== kind)),
		)
		try {
			await hare.agent.stub.dismissPostTurnErrors(upTo, kind)
		} catch (error) {
			console.error('Could not dismiss the background notice', error)
			await queryClient.invalidateQueries({ queryKey })
		}
	}

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-2">
			<Alert>
				<InfoIcon />
				<AlertDescription className="space-y-2">
					{errors.map((error) => (
						<div key={error.kind} className="flex items-start gap-2">
							<div className="min-w-0 flex-1">
								<p>{postTurnErrorText(error.kind)}</p>
								<details className="text-muted-foreground text-xs">
									<summary className="cursor-pointer">Details</summary>
									<p className="break-words">{error.message}</p>
									<LocalDateTime value={error.createdAt} />
								</details>
							</div>
							<Button
								size="icon-xs"
								variant="ghost"
								aria-label={`Dismiss: ${postTurnErrorText(error.kind)}`}
								onClick={() => dismiss(error.createdAt, error.kind)}
							>
								<XIcon />
							</Button>
						</div>
					))}
					{errors.length > 1 && (
						<Button size="xs" variant="ghost" onClick={() => dismiss(newest.createdAt)}>
							Dismiss all
						</Button>
					)}
				</AlertDescription>
			</Alert>
		</div>
	)
}
