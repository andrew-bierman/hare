import {
	extractVaultedToolOutputRef,
	type ToolOutputSlice,
	type VaultedToolOutputRef,
} from '@hare/kit/browser'
import {
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CopyIcon,
	FileTextIcon,
	Loader2Icon,
	SearchIcon,
	XIcon,
} from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const loadVaultedToolOutputDialog = () =>
	import('./tool-output-viewer-dialog').then((m) => ({ default: m.VaultedToolOutputDialog }))
const LazyVaultedToolOutputDialog = lazy(loadVaultedToolOutputDialog)

export interface ToolOutputCursor {
	offset?: number
	startLine?: number
}

export function formatToolOutputStats(ref: VaultedToolOutputRef): string {
	const parts: string[] = []
	if (typeof ref.totalChars === 'number') parts.push(`${ref.totalChars.toLocaleString()} chars`)
	if (typeof ref.totalLines === 'number') parts.push(`${ref.totalLines.toLocaleString()} lines`)
	return parts.join(' · ')
}

function formatSliceRange(slice: ToolOutputSlice): string {
	if (slice.mode === 'search') {
		const count = slice.matchCount ?? 0
		return `${count} ${count === 1 ? 'match' : 'matches'}`
	}
	if (slice.startLine !== undefined && slice.endLine !== undefined) {
		return `Lines ${slice.startLine.toLocaleString()}–${slice.endLine.toLocaleString()} of ${slice.totalLines.toLocaleString()}`
	}
	if (slice.startOffset !== undefined && slice.endOffset !== undefined) {
		return `Chars ${slice.startOffset.toLocaleString()}–${slice.endOffset.toLocaleString()} of ${slice.totalChars.toLocaleString()}`
	}
	return `${slice.totalChars.toLocaleString()} chars`
}

/** Pure banner shown under truncated tool outputs that have a saved DO vault handle. */
export function VaultedToolOutputBanner({
	outputRef,
	onInspect,
	onPrefetch,
}: {
	outputRef: VaultedToolOutputRef
	onInspect: () => void
	onPrefetch?: () => void
}) {
	const stats = formatToolOutputStats(outputRef)
	return (
		<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
				<FileTextIcon className="size-3.5 shrink-0" />
				<span className="font-medium text-foreground">Full output vaulted</span>
				{stats && <span>({stats})</span>}
				<code className="min-w-0 max-w-full rounded bg-muted px-1 py-0.5 text-[11px] wrap-anywhere">
					{outputRef.id}
				</code>
			</div>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="h-7 text-xs"
				onMouseEnter={onPrefetch}
				onFocus={onPrefetch}
				onClick={onInspect}
			>
				Inspect full output
			</Button>
		</div>
	)
}

function ToolOutputSliceBody({
	loading,
	error,
	slice,
	activeQuery,
	onRetry,
}: {
	loading: boolean
	error?: string
	slice: ToolOutputSlice | null | undefined
	activeQuery: string
	onRetry: () => void
}) {
	if (loading) {
		return (
			<div className="flex items-center gap-2 p-3 text-muted-foreground text-xs">
				<Loader2Icon className="size-3.5 animate-spin" />
				<span>Loading vaulted output…</span>
			</div>
		)
	}
	if (error) {
		return (
			<div className="flex items-center justify-between gap-2 p-3 text-destructive text-xs">
				<span>Failed to load vaulted output: {error}</span>
				<Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={onRetry}>
					Retry
				</Button>
			</div>
		)
	}
	if (slice === null) {
		return (
			<p className="p-3 text-muted-foreground text-xs">
				This output is no longer in the thread vault (only the most recent 200 outputs are
				retained).
			</p>
		)
	}
	if (!slice) return null
	return (
		<ArtifactPreview
			content={slice.content}
			contentType={slice.contentType}
			toolName={slice.toolName}
			id={slice.id}
			startLine={slice.startLine ?? 1}
			highlightQuery={activeQuery}
			className="min-h-0 flex-1"
		/>
	)
}

/** Pure body of the vaulted tool output viewer dialog, testable without a live Agent socket. */
export function ToolOutputViewerView({
	outputRef,
	slice,
	loading,
	error,
	searchDraft,
	activeQuery,
	canGoBack,
	copied,
	onSearchDraftChange,
	onSearchSubmit,
	onClearSearch,
	onPrevPage,
	onNextPage,
	onCopy,
	onRetry,
}: {
	outputRef: VaultedToolOutputRef
	slice: ToolOutputSlice | null | undefined
	loading: boolean
	error?: string
	searchDraft: string
	activeQuery: string
	canGoBack: boolean
	copied: boolean
	onSearchDraftChange: (value: string) => void
	onSearchSubmit: () => void
	onClearSearch: () => void
	onPrevPage: () => void
	onNextPage: () => void
	onCopy: () => void
	onRetry: () => void
}) {
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3">
			<form
				className="flex items-center gap-2"
				onSubmit={(e) => {
					e.preventDefault()
					onSearchSubmit()
				}}
			>
				<div className="relative flex-1">
					<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={searchDraft}
						onChange={(e) => onSearchDraftChange(e.target.value)}
						placeholder="Filter lines by substring…"
						className="h-8 pl-8 text-xs"
						aria-label="Filter vaulted output"
					/>
				</div>
				<Button type="submit" size="sm" variant="secondary" className="h-8 text-xs">
					Search
				</Button>
				{activeQuery && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="h-8 px-2 text-xs"
						onClick={onClearSearch}
					>
						<XIcon className="mr-1 size-3.5" />
						Clear
					</Button>
				)}
			</form>

			<div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
				<div className="flex flex-wrap items-center gap-2">
					{slice ? (
						<>
							<span>{formatSliceRange(slice)}</span>
							<Badge variant="outline" className="text-[10px] uppercase">
								{slice.contentType}
							</Badge>
							{slice.truncatedAtStore && (
								<Badge variant="secondary" className="text-[10px]">
									Vault capped at 512 KB
								</Badge>
							)}
						</>
					) : (
						<span>Handle {outputRef.id}</span>
					)}
				</div>
				<div className="flex items-center gap-1.5">
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-7 px-2 text-xs"
						disabled={!slice?.content}
						onClick={onCopy}
					>
						{copied ? (
							<>
								<CheckIcon className="mr-1 size-3.5" />
								Copied
							</>
						) : (
							<>
								<CopyIcon className="mr-1 size-3.5" />
								Copy slice
							</>
						)}
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-7 px-2 text-xs"
						disabled={loading || !canGoBack}
						onClick={onPrevPage}
					>
						<ChevronLeftIcon className="size-3.5" />
						Prev
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-7 px-2 text-xs"
						disabled={loading || !slice?.hasMore}
						onClick={onNextPage}
					>
						Next
						<ChevronRightIcon className="size-3.5" />
					</Button>
				</div>
			</div>

			<div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-muted/40">
				<ToolOutputSliceBody
					loading={loading}
					error={error}
					slice={slice}
					activeQuery={activeQuery}
					onRetry={onRetry}
				/>
			</div>
		</div>
	)
}

/** Connected control rendered below a tool output when a vaulted full-output handle is present. */
export function VaultedToolOutputControl({ output }: { output: unknown }) {
	const outputRef = extractVaultedToolOutputRef(output)
	const [open, setOpen] = useState(false)
	if (!outputRef) return null
	return (
		<>
			<VaultedToolOutputBanner
				outputRef={outputRef}
				onPrefetch={() => void loadVaultedToolOutputDialog()}
				onInspect={() => setOpen(true)}
			/>
			{open ? (
				<Suspense fallback={null}>
					<LazyVaultedToolOutputDialog outputRef={outputRef} open={open} onOpenChange={setOpen} />
				</Suspense>
			) : null}
		</>
	)
}
