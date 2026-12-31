import type { VaultedToolOutputRef } from '@hare/kit/browser'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import {
	formatToolOutputStats,
	type ToolOutputCursor,
	ToolOutputViewerView,
} from './tool-output-viewer'

const SLICE_LIMIT_CHARS = 8_000

function buildToolOutputQueryInput(
	outputRef: VaultedToolOutputRef,
	activeQuery: string,
	currentCursor: ToolOutputCursor,
) {
	return {
		id: outputRef.id,
		limit: SLICE_LIMIT_CHARS,
		...(activeQuery
			? {
					query: activeQuery,
					...(currentCursor.startLine ? { startLine: currentCursor.startLine } : {}),
				}
			: { offset: currentCursor.offset ?? 0 }),
	}
}

export function VaultedToolOutputDialog({
	outputRef,
	open,
	onOpenChange,
}: {
	outputRef: VaultedToolOutputRef
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const queryClient = useQueryClient()
	const [searchDraft, setSearchDraft] = useState('')
	const [activeQuery, setActiveQuery] = useState('')
	const [history, setHistory] = useState<ToolOutputCursor[]>([{ offset: 0 }])
	const { copied, copy } = useCopyFeedback()

	const hare = useHareAgent()
	const currentCursor = history.at(-1) ?? { offset: 0 }
	const queryInput = buildToolOutputQueryInput(outputRef, activeQuery, currentCursor)

	const { data, isLoading, error, refetch } = useQuery({
		...callQuery(hare, 'readToolOutput', queryInput),
		enabled: open,
		staleTime: 60_000,
	})

	// Prefetch next slice so paging through large vaulted outputs renders instantaneously.
	useEffect(() => {
		if (!open || !data?.hasMore) return
		const nextCursor: ToolOutputCursor | null =
			activeQuery && data.nextStartLine !== undefined
				? { startLine: data.nextStartLine }
				: data.nextOffset !== undefined
					? { offset: data.nextOffset }
					: null
		if (!nextCursor) return
		const nextInput = buildToolOutputQueryInput(outputRef, activeQuery, nextCursor)
		void queryClient.prefetchQuery({
			...callQuery(hare, 'readToolOutput', nextInput),
			staleTime: 60_000,
		})
	}, [queryClient, hare, open, outputRef, activeQuery, data])

	const handleNextPage = () => {
		if (!data?.hasMore) return
		if (activeQuery && data.nextStartLine !== undefined) {
			setHistory((prev) => [...prev, { startLine: data.nextStartLine }])
		} else if (data.nextOffset !== undefined) {
			setHistory((prev) => [...prev, { offset: data.nextOffset }])
		}
	}

	const handlePrevPage = () => {
		setHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev))
	}

	const handleSearchSubmit = () => {
		const trimmed = searchDraft.trim()
		setActiveQuery(trimmed)
		setHistory([trimmed ? { startLine: 1 } : { offset: 0 }])
	}

	const handleClearSearch = () => {
		setSearchDraft('')
		setActiveQuery('')
		setHistory([{ offset: 0 }])
	}

	const handleCopy = () => {
		if (!data?.content) return
		void copy(data.content)
	}

	const stats = formatToolOutputStats(outputRef)

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl">
				<DialogHeader className="min-w-0">
					<DialogTitle className="flex min-w-0 items-center gap-2 text-base">
						<span className="min-w-0 wrap-anywhere">
							{data?.toolName ? `Vaulted output: ${data.toolName}` : 'Vaulted tool output'}
						</span>
					</DialogTitle>
					<DialogDescription className="min-w-0 text-xs wrap-anywhere">
						Handle{' '}
						<code className="rounded bg-muted px-1 py-0.5 wrap-anywhere">{outputRef.id}</code>
						{stats ? ` · ${stats}` : ''}
					</DialogDescription>
				</DialogHeader>
				<ToolOutputViewerView
					outputRef={outputRef}
					slice={data}
					loading={isLoading}
					error={error instanceof Error ? error.message : error ? String(error) : undefined}
					searchDraft={searchDraft}
					activeQuery={activeQuery}
					canGoBack={history.length > 1}
					copied={copied === true}
					onSearchDraftChange={setSearchDraft}
					onSearchSubmit={handleSearchSubmit}
					onClearSearch={handleClearSearch}
					onPrevPage={handlePrevPage}
					onNextPage={handleNextPage}
					onCopy={handleCopy}
					onRetry={() => void refetch()}
				/>
			</DialogContent>
		</Dialog>
	)
}
