// Surfaces background post-turn failures (compaction, push, hooks) persisted by HareChat or broadcast live.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon, InfoIcon, XIcon } from 'lucide-react'
import { useEffect } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { type PostTurnErrorKind, type PostTurnErrorRow, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import {
	isPostTurnErrorsClearedFrame,
	latestPostTurnErrors,
	mergePostTurnErrors,
	postTurnErrorFromFrame,
	postTurnErrorText,
} from '@/lib/post-turn-errors'

/** Every stored row (the agent keeps 100), so one task's repeats cannot hide another task's failure. */
const POST_TURN_ERROR_LIMIT = 100

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
}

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
				<AlertDescription className="space-y-3">
					{errors.map((error) => (
						<Collapsible key={error.kind} className="group/failure">
							<div className="flex items-start gap-2">
								<div className="min-w-0 flex-1">
									<div>{postTurnErrorText(error.kind)}</div>
									<CollapsibleTrigger className="mt-1 flex items-center gap-1 rounded-sm text-xs outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
										Details
										<ChevronDownIcon className="size-3 transition-transform group-data-[state=open]/failure:rotate-180" />
									</CollapsibleTrigger>
								</div>
								<Button
									size="icon-xs"
									variant="ghost"
									className="-mt-0.5"
									aria-label={`Dismiss: ${postTurnErrorText(error.kind)}`}
									onClick={() => dismiss(error.createdAt, error.kind)}
								>
									<XIcon />
								</Button>
							</div>
							<CollapsibleContent className="mt-2 rounded-md bg-muted px-2 py-1.5 text-xs">
								<div className="text-foreground">{error.message}</div>
								<LocalDateTime value={error.createdAt} options={TIME_FORMAT} />
							</CollapsibleContent>
						</Collapsible>
					))}
					{errors.length > 1 && (
						<Button
							size="xs"
							variant="ghost"
							className="-ml-2"
							onClick={() => dismiss(newest.createdAt)}
						>
							Dismiss all
						</Button>
					)}
				</AlertDescription>
			</Alert>
		</div>
	)
}
