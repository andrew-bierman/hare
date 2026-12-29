// Full-text search dialog over the agent's entire thread history, including compacted messages.
import { useQuery } from '@tanstack/react-query'
import { SearchIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { type HistorySearchMatch, useHareAgent } from '@/lib/hare-chat'
import { MAX_THREAD_SEARCH_CHARS, validateThreadSearchQuery } from '@/lib/post-turn-errors'

const SEARCH_LIMIT = 20

function roleLabel(role: string): string {
	if (role === 'user') return 'You'
	if (role === 'assistant') return 'Assistant'
	return role
}

export function ThreadSearchTrigger({
	agentName,
	disabled,
}: {
	agentName: string
	disabled?: boolean
}) {
	const [open, setOpen] = useState(false)

	useEffect(() => {
		if (disabled) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault()
				setOpen((prev) => !prev)
			}
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [disabled])

	return (
		<>
			<PromptInputButton
				disabled={disabled}
				tooltip="Search thread history (⌘K)"
				aria-label="Search thread history"
				aria-keyshortcuts="Meta+K Control+K"
				onClick={() => setOpen(true)}
			>
				<SearchIcon className="size-4" />
			</PromptInputButton>
			{open ? (
				<ThreadSearchDialog
					agentName={agentName}
					disabled={disabled}
					open={open}
					onOpenChange={setOpen}
				/>
			) : null}
		</>
	)
}

function ThreadSearchDialog({
	agentName,
	disabled,
	open,
	onOpenChange,
}: {
	agentName: string
	disabled?: boolean
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const { agent, agentId } = useHareAgent()
	const [draft, setDraft] = useState('')
	const [submitted, setSubmitted] = useState<{ query: string; nonce: number } | null>(null)
	const [validationError, setValidationError] = useState<string | null>(null)

	const search = useQuery({
		queryKey: ['hare-chat', agentId, 'searchHistory', submitted?.query, submitted?.nonce],
		queryFn: () => agent.stub.searchHistory(submitted?.query ?? '', SEARCH_LIMIT),
		enabled: submitted !== null,
		staleTime: 0,
		retry: false,
	})

	const handleSubmit = (event: React.FormEvent) => {
		event.preventDefault()
		const checked = validateThreadSearchQuery(draft)
		if (checked.error) {
			setValidationError(checked.error)
			return
		}
		setValidationError(null)
		setSubmitted((prev) => ({ query: checked.query, nonce: (prev?.nonce ?? 0) + 1 }))
	}

	const submittedQuery = submitted?.query ?? null
	const searching = search.isFetching
	const matches: readonly HistorySearchMatch[] = search.data ?? []

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				onOpenChange(nextOpen)
				if (!nextOpen) setValidationError(null)
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Search {agentName} history</DialogTitle>
					<DialogDescription>
						Full-text search across the full thread, including messages folded into compaction
						summaries.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleSubmit} className="flex items-center gap-2">
					<Input
						value={draft}
						onChange={(e) => {
							setDraft(e.target.value)
							if (validationError) setValidationError(null)
						}}
						placeholder="Search messages…"
						aria-label="Search thread history query"
						maxLength={MAX_THREAD_SEARCH_CHARS + 20}
						autoFocus
					/>
					<Button type="submit" size="sm" disabled={searching || disabled}>
						{searching ? <Spinner /> : 'Search'}
					</Button>
				</form>
				{validationError && <p className="text-destructive text-xs">{validationError}</p>}
				{search.isError && (
					<p className="text-destructive text-xs">
						{search.error instanceof Error ? search.error.message : 'Search failed.'}
					</p>
				)}
				{submittedQuery !== null && !searching && !search.isError && (
					<div className="max-h-80 space-y-2 overflow-y-auto pr-1">
						{matches.length === 0 ? (
							<p className="py-6 text-center text-muted-foreground text-xs">
								No messages matched &ldquo;{submittedQuery}&rdquo;.
							</p>
						) : (
							matches.map((match) => (
								<div
									key={match.id}
									className="space-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-xs"
								>
									<div className="flex items-center justify-between gap-2">
										<Badge variant={match.role === 'user' ? 'secondary' : 'outline'}>
											{roleLabel(match.role)}
										</Badge>
										{match.createdAt !== null && (
											<span className="text-muted-foreground">
												<LocalDateTime value={match.createdAt} />
											</span>
										)}
									</div>
									<p className="break-words text-foreground leading-relaxed">{match.snippet}</p>
								</div>
							))
						)}
					</div>
				)}
			</DialogContent>
		</Dialog>
	)
}
