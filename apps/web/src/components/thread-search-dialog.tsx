// Full-text search dialog over the agent's entire thread history, including compacted messages.
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { SearchIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useDebounceValue } from 'usehooks-ts'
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
import { findMessageElement, highlightSegments, nextActiveIndex } from '@/lib/thread-search'

const SEARCH_LIMIT = 20
/** Pause after the last keystroke before searching as you type. */
const SEARCH_DEBOUNCE_MS = 250
const HIT_FLASH_MS = 1_600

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

function Highlighted({ text, query }: { text: string; query: string }) {
	return (
		<>
			{highlightSegments(text, query).map((segment, index) =>
				segment.match ? (
					<mark key={index} className="rounded-sm bg-primary/20 px-0.5 text-foreground">
						{segment.text}
					</mark>
				) : (
					<span key={index}>{segment.text}</span>
				),
			)}
		</>
	)
}

/** Scrolls a rendered message into view with a brief ring; false when it is outside the loaded window. */
function revealMessage(messageId: string): boolean {
	const el = findMessageElement(document, messageId)
	if (!el) return false
	el.scrollIntoView({ block: 'center', behavior: 'smooth' })
	el.classList.add(
		'rounded-lg',
		'ring-2',
		'ring-primary/60',
		'ring-offset-4',
		'ring-offset-background',
	)
	window.setTimeout(() => {
		el.classList.remove('ring-2', 'ring-primary/60', 'ring-offset-4', 'ring-offset-background')
	}, HIT_FLASH_MS)
	return true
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
	const listboxId = useId()
	const [draft, setDraft] = useState('')
	const [debouncedDraft] = useDebounceValue(draft, SEARCH_DEBOUNCE_MS)
	const [submitted, setSubmitted] = useState<{ query: string; nonce: number } | null>(null)
	const [validationError, setValidationError] = useState<string | null>(null)
	const [notice, setNotice] = useState<string | null>(null)
	const [active, setActive] = useState<{ query: string; index: number } | null>(null)
	const optionRefs = useRef(new Map<number, HTMLElement>())

	// Search as you type: once typing pauses, the trimmed draft becomes the query (empty or oversized drafts are
	// left for the explicit submit to report).
	useEffect(() => {
		const checked = validateThreadSearchQuery(debouncedDraft)
		if (checked.error) return
		setSubmitted((prev) =>
			prev?.query === checked.query
				? prev
				: { query: checked.query, nonce: (prev?.nonce ?? 0) + 1 },
		)
	}, [debouncedDraft])

	const search = useQuery({
		queryKey: ['hare-chat', agentId, 'searchHistory', submitted?.query, submitted?.nonce],
		queryFn: () => agent.stub.searchHistory(submitted?.query ?? '', SEARCH_LIMIT),
		enabled: submitted !== null,
		staleTime: 0,
		retry: false,
		placeholderData: keepPreviousData,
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
	const draftIsEmpty = draft.trim() === ''
	const settling = draft.trim() !== (submittedQuery ?? '') && !draftIsEmpty
	const searching = search.isFetching || settling
	const matches: readonly HistorySearchMatch[] = search.data ?? []
	const activeIndex =
		active && active.query === submittedQuery && active.index < matches.length ? active.index : null

	useEffect(() => {
		if (activeIndex !== null)
			optionRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' })
	}, [activeIndex])

	const select = (match: HistorySearchMatch) => {
		if (revealMessage(match.id)) {
			onOpenChange(false)
			return
		}
		setNotice(
			'That message is in earlier history. Scroll up in the chat to load it, then search again.',
		)
	}

	const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		const key = event.key
		if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
			// Home/End stay text-caret keys until a result is active.
			if ((key === 'Home' || key === 'End') && activeIndex === null) return
			if (matches.length === 0) return
			event.preventDefault()
			const index = nextActiveIndex(activeIndex, matches.length, key)
			setNotice(null)
			setActive(index === null || submittedQuery === null ? null : { query: submittedQuery, index })
			return
		}
		if (key === 'Enter' && activeIndex !== null) {
			event.preventDefault()
			const match = matches[activeIndex]
			if (match) select(match)
		}
	}

	const showResults = submittedQuery !== null && !draftIsEmpty && !search.isError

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
						summaries. Use ↑ ↓ to pick a result and Enter to jump to it.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleSubmit} className="flex items-center gap-2">
					<Input
						value={draft}
						onChange={(e) => {
							setDraft(e.target.value)
							setNotice(null)
							if (validationError) setValidationError(null)
						}}
						onKeyDown={handleInputKeyDown}
						placeholder="Search messages…"
						aria-label="Search thread history query"
						role="combobox"
						aria-expanded={showResults && matches.length > 0}
						aria-controls={listboxId}
						aria-autocomplete="list"
						aria-activedescendant={activeIndex === null ? undefined : `${listboxId}-${activeIndex}`}
						maxLength={MAX_THREAD_SEARCH_CHARS + 20}
						autoComplete="off"
						autoFocus
					/>
					<Button type="submit" size="sm" disabled={search.isFetching || disabled}>
						{searching ? <Spinner /> : 'Search'}
					</Button>
				</form>
				{validationError && <p className="text-destructive text-xs">{validationError}</p>}
				{notice && (
					<p role="status" className="text-muted-foreground text-xs">
						{notice}
					</p>
				)}
				{search.isError && (
					<p className="text-destructive text-xs">
						{search.error instanceof Error ? search.error.message : 'Search failed.'}
					</p>
				)}
				{showResults && (
					<div
						id={listboxId}
						role="listbox"
						aria-label="Matching messages"
						aria-busy={searching}
						className={`max-h-80 space-y-2 overflow-y-auto pr-1 transition-opacity ${searching ? 'opacity-60' : ''}`}
					>
						{matches.length === 0
							? !searching && (
									<p className="py-6 text-center text-muted-foreground text-xs">
										No messages matched &ldquo;{submittedQuery}&rdquo;.
									</p>
								)
							: matches.map((match, index) => (
									<div
										key={match.id}
										id={`${listboxId}-${index}`}
										role="option"
										aria-selected={index === activeIndex}
										ref={(el) => {
											if (el) optionRefs.current.set(index, el)
											else optionRefs.current.delete(index)
										}}
										onClick={() => select(match)}
										onMouseMove={() =>
											activeIndex !== index &&
											submittedQuery !== null &&
											setActive({ query: submittedQuery, index })
										}
										className={`cursor-pointer space-y-1 rounded-lg border px-3 py-2 text-xs ${
											index === activeIndex ? 'border-primary bg-accent' : 'bg-muted/30'
										}`}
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
										<p className="break-words text-foreground leading-relaxed">
											<Highlighted text={match.snippet} query={submittedQuery ?? ''} />
										</p>
									</div>
								))}
					</div>
				)}
			</DialogContent>
		</Dialog>
	)
}
