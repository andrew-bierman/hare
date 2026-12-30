// Rich artifact previewer for vaulted tool outputs, attachments, and uploaded files:
// auto-detects unified diffs (with file jumps), JSON, CSV/TSV tables, severity-colored logs, and
// plain text with line numbers, wrap, jump-to-match highlights, copy, and download.
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	CopyIcon,
	DownloadIcon,
	HashIcon,
	WrapTextIcon,
} from 'lucide-react'
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { LogArtifactView, TableArtifactView } from '@/components/artifact-preview-structured'
import {
	DiffArtifactView,
	JsonArtifactView,
	PlainLinesArtifactView,
} from '@/components/artifact-preview-views'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	analyzeLogArtifact,
	collectMatchingLineIndices,
	extractDiffFiles,
	filterLogLines,
	type LogLevelFilter,
	parseTabularArtifact,
	stepMatchIndex,
} from '@/lib/artifact-inspector'
import {
	type ArtifactKind,
	countQueryMatches,
	detectArtifactKind,
	formatArtifactJson,
	inferArtifactLanguage,
	inferDownloadFilename,
	parseUnifiedDiff,
} from '@/lib/artifact-preview'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { cn } from '@/lib/utils'

function triggerTextDownload(content: string, filename: string) {
	if (typeof document === 'undefined' || typeof URL === 'undefined') return
	const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
	const objectUrl = URL.createObjectURL(blob)
	const link = document.createElement('a')
	link.href = objectUrl
	link.download = filename
	link.click()
	setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

type RichPreviewMode = 'diff' | 'json' | 'table' | 'log'

function richModeLabel(mode: RichPreviewMode): string {
	switch (mode) {
		case 'diff':
			return 'Diff'
		case 'json':
			return 'Formatted'
		case 'table':
			return 'Table'
		case 'log':
			return 'Logs'
	}
}

export interface ArtifactPreviewProps {
	content: string
	contentType?: string
	filename?: string
	mediaType?: string
	toolName?: string
	id?: string
	startLine?: number
	highlightQuery?: string
	emptyLabel?: string
	showToolbar?: boolean
	className?: string
}

/**
 * Rich artifact preview with auto-detected Unified Diff, pretty-printed JSON, CSV/TSV tables,
 * severity-filtered Logs, line numbers, word wrap, jump-to-match highlights, copy, and download.
 */
export const ArtifactPreview = memo(function ArtifactPreview({
	content,
	contentType,
	filename,
	mediaType,
	toolName,
	id,
	startLine = 1,
	highlightQuery = '',
	emptyLabel = '(empty slice)',
	showToolbar = true,
	className,
}: ArtifactPreviewProps) {
	const detectedKind: ArtifactKind = useMemo(
		() => detectArtifactKind({ content, contentType, filename, mediaType }),
		[content, contentType, filename, mediaType],
	)
	const parsedDiff = useMemo(
		() => (detectedKind === 'diff' ? parseUnifiedDiff(content) : null),
		[detectedKind, content],
	)
	const diffFiles = useMemo(
		() => (parsedDiff ? extractDiffFiles(parsedDiff.lines) : []),
		[parsedDiff],
	)
	const formattedJson = useMemo(
		() => (detectedKind === 'json' ? formatArtifactJson(content) : null),
		[detectedKind, content],
	)
	const parsedTable = useMemo(
		() =>
			detectedKind === 'text' || detectedKind === 'code'
				? parseTabularArtifact({ content, filename, mediaType })
				: null,
		[detectedKind, content, filename, mediaType],
	)
	const analyzedLog = useMemo(
		() =>
			!parsedTable && (detectedKind === 'text' || detectedKind === 'code')
				? analyzeLogArtifact({ content, filename, mediaType, startLine })
				: null,
		[parsedTable, detectedKind, content, filename, mediaType, startLine],
	)

	const richKind: RichPreviewMode | null =
		detectedKind === 'diff' && parsedDiff !== null
			? 'diff'
			: detectedKind === 'json' && Boolean(formattedJson?.valid)
				? 'json'
				: parsedTable !== null
					? 'table'
					: analyzedLog !== null
						? 'log'
						: null

	const [viewMode, setViewMode] = useState<'rich' | 'raw'>('rich')
	const [showLineNumbers, setShowLineNumbers] = useState(true)
	const [wrapLines, setWrapLines] = useState(true)
	const [logFilter, setLogFilter] = useState<LogLevelFilter>('all')
	const [matchState, setMatchState] = useState<{ query: string; index: number }>({
		query: '',
		index: 0,
	})
	const { copied, copy } = useCopyFeedback()
	const rowRefs = useRef(new Map<number, HTMLDivElement>())

	const registerRowRef = useCallback((index: number, el: HTMLDivElement | null) => {
		if (el) rowRefs.current.set(index, el)
		else rowRefs.current.delete(index)
	}, [])

	const scrollToRow = useCallback((index: number) => {
		rowRefs.current.get(index)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
	}, [])

	const activeRich = richKind !== null && viewMode === 'rich'
	const activeMode: RichPreviewMode | 'raw' = activeRich && richKind ? richKind : 'raw'

	const languageLabel = useMemo(() => {
		if (parsedTable && !filename) return parsedTable.delimiter === '\t' ? 'TSV' : 'CSV'
		if (analyzedLog && !filename) return 'Logs'
		return inferArtifactLanguage({ kind: detectedKind, filename, mediaType, content })
	}, [parsedTable, analyzedLog, detectedKind, filename, mediaType, content])

	const visibleText =
		activeMode === 'json' && formattedJson?.valid ? formattedJson.formatted : content
	const plainLines = useMemo(() => content.split('\n'), [content])

	const searchableLines = useMemo<readonly string[]>(() => {
		if (!highlightQuery.trim()) return []
		if (activeMode === 'diff' && parsedDiff) return parsedDiff.lines.map((l) => l.text)
		if (activeMode === 'json' && formattedJson?.valid) return formattedJson.formatted.split('\n')
		if (activeMode === 'log' && analyzedLog) {
			return filterLogLines(analyzedLog.lines, logFilter).map((l) => l.text)
		}
		if (activeMode === 'table') return []
		return plainLines
	}, [highlightQuery, activeMode, parsedDiff, formattedJson, analyzedLog, logFilter, plainLines])

	const matchingLineIndices = useMemo(
		() => collectMatchingLineIndices(searchableLines, highlightQuery),
		[searchableLines, highlightQuery],
	)
	const activeMatchPos =
		matchingLineIndices.length === 0
			? 0
			: matchState.query === highlightQuery
				? Math.min(matchState.index, matchingLineIndices.length - 1)
				: 0
	const activeMatchLineIndex =
		matchingLineIndices.length > 0 ? (matchingLineIndices[activeMatchPos] ?? null) : null

	const stepMatch = useCallback(
		(direction: 'next' | 'prev') => {
			if (matchingLineIndices.length === 0) return
			const nextPos = stepMatchIndex(activeMatchPos, matchingLineIndices.length, direction)
			setMatchState({ query: highlightQuery, index: nextPos })
			const targetRow = matchingLineIndices[nextPos]
			if (targetRow !== undefined) scrollToRow(targetRow)
		},
		[matchingLineIndices, activeMatchPos, highlightQuery, scrollToRow],
	)

	const highlightCount = useMemo(
		() => (highlightQuery.trim() ? countQueryMatches(visibleText, highlightQuery) : 0),
		[visibleText, highlightQuery],
	)
	const downloadName = useMemo(
		() => inferDownloadFilename({ filename, toolName, id, kind: detectedKind }),
		[filename, toolName, id, detectedKind],
	)

	if (!content) {
		return <pre className="p-3 font-mono text-xs text-muted-foreground">{emptyLabel}</pre>
	}

	return (
		<div className={cn('flex min-h-0 flex-col', className)}>
			{showToolbar && (
				<div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/60 px-2.5 py-1.5 text-xs">
					<div className="flex flex-wrap items-center gap-1.5">
						{languageLabel && (
							<Badge variant="outline" className="text-[10px]">
								{languageLabel}
							</Badge>
						)}
						{parsedDiff && (
							<>
								{parsedDiff.summary.files > 0 && (
									<Badge variant="secondary" className="text-[10px]">
										{parsedDiff.summary.files} {parsedDiff.summary.files === 1 ? 'file' : 'files'}
									</Badge>
								)}
								<Badge
									variant="outline"
									className="border-emerald-500/40 text-[10px] text-emerald-700 tabular-nums dark:text-emerald-300"
								>
									+{parsedDiff.summary.additions}
								</Badge>
								<Badge
									variant="outline"
									className="border-rose-500/40 text-[10px] text-rose-700 tabular-nums dark:text-rose-300"
								>
									-{parsedDiff.summary.deletions}
								</Badge>
							</>
						)}
						{formattedJson?.valid && formattedJson.entryCount !== null && (
							<Badge variant="secondary" className="text-[10px] tabular-nums">
								{formattedJson.entryCount}{' '}
								{formattedJson.topLevelType === 'array'
									? formattedJson.entryCount === 1
										? 'item'
										: 'items'
									: formattedJson.entryCount === 1
										? 'key'
										: 'keys'}
							</Badge>
						)}
						{parsedTable && (
							<Badge variant="secondary" className="text-[10px] tabular-nums">
								{parsedTable.totalRows.toLocaleString()}{' '}
								{parsedTable.totalRows === 1 ? 'row' : 'rows'} · {parsedTable.headers.length} cols
							</Badge>
						)}
						{analyzedLog && (
							<>
								{analyzedLog.summary.errors > 0 && (
									<Badge
										variant="outline"
										className="border-rose-500/40 text-[10px] text-rose-700 tabular-nums dark:text-rose-300"
									>
										{analyzedLog.summary.errors}{' '}
										{analyzedLog.summary.errors === 1 ? 'error' : 'errors'}
									</Badge>
								)}
								{analyzedLog.summary.warnings > 0 && (
									<Badge
										variant="outline"
										className="border-amber-500/40 text-[10px] text-amber-700 tabular-nums dark:text-amber-300"
									>
										{analyzedLog.summary.warnings}{' '}
										{analyzedLog.summary.warnings === 1 ? 'warning' : 'warnings'}
									</Badge>
								)}
							</>
						)}
						{highlightQuery.trim() && (
							<div className="inline-flex items-center gap-1">
								<Badge variant="secondary" className="text-[10px] tabular-nums">
									{highlightCount} {highlightCount === 1 ? 'highlight' : 'highlights'}
								</Badge>
								{matchingLineIndices.length > 0 && (
									<div
										className="inline-flex items-center rounded border bg-background px-1 text-[10px] text-muted-foreground tabular-nums"
										role="group"
										aria-label="Jump between highlighted lines"
									>
										<span className="px-1">
											{activeMatchPos + 1}/{matchingLineIndices.length}
										</span>
										<button
											type="button"
											aria-label="Previous matching line"
											className="p-0.5 hover:text-foreground"
											onClick={() => stepMatch('prev')}
										>
											<ChevronUpIcon className="size-3" />
										</button>
										<button
											type="button"
											aria-label="Next matching line"
											className="p-0.5 hover:text-foreground"
											onClick={() => stepMatch('next')}
										>
											<ChevronDownIcon className="size-3" />
										</button>
									</div>
								)}
							</div>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-1">
						{richKind && (
							<div
								className="inline-flex rounded-md border bg-background p-0.5"
								role="group"
								aria-label="Artifact view mode"
							>
								<button
									type="button"
									aria-pressed={viewMode === 'rich'}
									onClick={() => setViewMode('rich')}
									className={cn(
										'rounded-xs px-2 py-0.5 text-[11px] font-medium transition-colors',
										viewMode === 'rich'
											? 'bg-secondary text-secondary-foreground'
											: 'text-muted-foreground hover:text-foreground',
									)}
								>
									{richModeLabel(richKind)}
								</button>
								<button
									type="button"
									aria-pressed={viewMode === 'raw'}
									onClick={() => setViewMode('raw')}
									className={cn(
										'rounded-xs px-2 py-0.5 text-[11px] font-medium transition-colors',
										viewMode === 'raw'
											? 'bg-secondary text-secondary-foreground'
											: 'text-muted-foreground hover:text-foreground',
									)}
								>
									Raw
								</button>
							</div>
						)}
						{activeMode !== 'table' && (
							<>
								<Button
									type="button"
									size="sm"
									variant={showLineNumbers ? 'secondary' : 'ghost'}
									className="h-6 px-2 text-[11px]"
									aria-pressed={showLineNumbers}
									onClick={() => setShowLineNumbers((prev) => !prev)}
								>
									<HashIcon className="mr-1 size-3" />
									Lines
								</Button>
								<Button
									type="button"
									size="sm"
									variant={wrapLines ? 'secondary' : 'ghost'}
									className="h-6 px-2 text-[11px]"
									aria-pressed={wrapLines}
									onClick={() => setWrapLines((prev) => !prev)}
								>
									<WrapTextIcon className="mr-1 size-3" />
									Wrap
								</Button>
							</>
						)}
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="h-6 px-2 text-[11px]"
							aria-label="Copy artifact content"
							onClick={() => void copy(visibleText, { errorMessage: 'Could not copy artifact.' })}
						>
							{copied === true ? (
								<>
									<CheckIcon className="mr-1 size-3" />
									Copied
								</>
							) : (
								<>
									<CopyIcon className="mr-1 size-3" />
									Copy
								</>
							)}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="h-6 px-2 text-[11px]"
							aria-label={`Download ${downloadName}`}
							onClick={() => triggerTextDownload(visibleText, downloadName)}
						>
							<DownloadIcon className="mr-1 size-3" />
							Download
						</Button>
					</div>
				</div>
			)}

			<div className="min-h-0 flex-1 overflow-auto">
				{activeMode === 'diff' && parsedDiff ? (
					<DiffArtifactView
						lines={parsedDiff.lines}
						diffFiles={diffFiles}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
						activeMatchLineIndex={activeMatchLineIndex}
						onJumpToLine={scrollToRow}
						registerRowRef={registerRowRef}
					/>
				) : activeMode === 'json' && formattedJson?.valid ? (
					<JsonArtifactView
						formatted={formattedJson.formatted}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
						activeMatchLineIndex={activeMatchLineIndex}
						registerRowRef={registerRowRef}
					/>
				) : activeMode === 'table' && parsedTable ? (
					<TableArtifactView table={parsedTable} highlightQuery={highlightQuery} />
				) : activeMode === 'log' && analyzedLog ? (
					<LogArtifactView
						lines={analyzedLog.lines}
						summary={analyzedLog.summary}
						logFilter={logFilter}
						onLogFilterChange={setLogFilter}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
						activeMatchLineIndex={activeMatchLineIndex}
						registerRowRef={registerRowRef}
					/>
				) : (
					<PlainLinesArtifactView
						lines={plainLines}
						content={content}
						startLine={startLine}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
						activeMatchLineIndex={activeMatchLineIndex}
						registerRowRef={registerRowRef}
					/>
				)}
			</div>
		</div>
	)
})
