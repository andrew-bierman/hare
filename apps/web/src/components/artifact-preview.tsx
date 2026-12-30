// Rich artifact previewer for vaulted tool outputs and uploaded files:
// auto-detects unified diffs, JSON, code, and plain text with line numbers, wrap, highlight, and download.
import { DownloadIcon, HashIcon, WrapTextIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	type ArtifactKind,
	countQueryMatches,
	detectArtifactKind,
	formatArtifactJson,
	inferArtifactLanguage,
	inferDownloadFilename,
	type JsonTokenKind,
	type ParsedDiffLine,
	parseUnifiedDiff,
	splitHighlightSegments,
	tokenizeJsonLine,
} from '@/lib/artifact-preview'
import { cn } from '@/lib/utils'

const JSON_TOKEN_CLASSES: Record<JsonTokenKind, string> = {
	key: 'text-sky-700 dark:text-sky-300',
	string: 'text-emerald-700 dark:text-emerald-300',
	number: 'text-amber-700 dark:text-amber-300',
	boolean: 'text-purple-700 dark:text-purple-300',
	null: 'text-purple-700 italic dark:text-purple-300',
	punctuation: 'text-muted-foreground',
	plain: '',
}

function HighlightedText({ text, query }: { text: string; query: string }) {
	if (!query.trim()) return <>{text}</>
	const segments = splitHighlightSegments(text, query)
	let offset = 0
	return (
		<>
			{segments.map((seg) => {
				const key = `${offset}-${seg.match ? 'm' : 'p'}`
				offset += seg.text.length
				return seg.match ? (
					<mark
						key={key}
						className="rounded-xs bg-amber-300/70 px-0.5 text-foreground dark:bg-amber-500/40"
					>
						{seg.text}
					</mark>
				) : (
					<span key={key}>{seg.text}</span>
				)
			})}
		</>
	)
}

function diffRowClasses(kind: ParsedDiffLine['kind']): string {
	switch (kind) {
		case 'add':
			return 'bg-emerald-500/12 text-emerald-950 dark:bg-emerald-500/15 dark:text-emerald-100'
		case 'remove':
			return 'bg-rose-500/12 text-rose-950 dark:bg-rose-500/15 dark:text-rose-100'
		case 'hunk':
			return 'bg-sky-500/10 text-sky-900 dark:bg-sky-500/15 dark:text-sky-200'
		case 'file-header':
			return 'bg-muted/80 font-semibold text-foreground'
		case 'meta':
			return 'text-muted-foreground italic'
		default:
			return ''
	}
}

function diffSignClasses(kind: ParsedDiffLine['kind']): string {
	if (kind === 'add') return 'text-emerald-700 dark:text-emerald-400'
	if (kind === 'remove') return 'text-rose-700 dark:text-rose-400'
	if (kind === 'hunk') return 'text-sky-700 dark:text-sky-400'
	return 'text-muted-foreground/60'
}

function DiffArtifactView({
	lines,
	showLineNumbers,
	wrapLines,
	highlightQuery,
}: {
	lines: readonly ParsedDiffLine[]
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
}) {
	return (
		<div
			className="font-mono text-xs leading-relaxed"
			data-artifact-mode="diff"
			role="region"
			aria-label="Unified diff preview"
		>
			{lines.map((line, index) => (
				<div
					key={`diff-${index + 1}-${line.kind}-${line.oldLine ?? 'x'}-${line.newLine ?? 'x'}`}
					data-diff-line-kind={line.kind}
					className={cn(
						'flex items-stretch gap-0 px-2 py-px hover:bg-foreground/[0.03]',
						diffRowClasses(line.kind),
					)}
				>
					{showLineNumbers && (
						<>
							<span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] text-muted-foreground/60 tabular-nums">
								{line.oldLine ?? ''}
							</span>
							<span className="w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right text-[11px] text-muted-foreground/60 tabular-nums">
								{line.newLine ?? ''}
							</span>
						</>
					)}
					<span
						className={cn(
							'w-5 shrink-0 select-none pl-1.5 text-center font-semibold',
							diffSignClasses(line.kind),
						)}
					>
						{line.kind === 'add' || line.kind === 'remove' ? line.prefix : ''}
					</span>
					<span
						className={cn(
							'min-w-0 flex-1 pl-1',
							wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
						)}
					>
						<HighlightedText text={line.text || ' '} query={highlightQuery} />
					</span>
				</div>
			))}
		</div>
	)
}

function JsonArtifactView({
	formatted,
	showLineNumbers,
	wrapLines,
	highlightQuery,
}: {
	formatted: string
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
}) {
	const lines = useMemo(() => formatted.split('\n'), [formatted])
	const queryTrimmed = highlightQuery.trim()
	return (
		<div
			className="font-mono text-xs leading-relaxed"
			data-artifact-mode="json"
			role="region"
			aria-label="Formatted JSON preview"
		>
			{lines.map((line, index) => {
				const tokens = tokenizeJsonLine(line)
				let tokenOffset = 0
				return (
					<div
						key={`json-${index + 1}`}
						className="flex items-stretch px-2 py-px hover:bg-foreground/[0.03]"
					>
						{showLineNumbers && (
							<span className="mr-3 w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right text-[11px] text-muted-foreground/60 tabular-nums">
								{index + 1}
							</span>
						)}
						<span
							className={cn(
								'min-w-0 flex-1',
								wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
							)}
						>
							{tokens.length === 0
								? ' '
								: tokens.map((tok) => {
										const tokKey = `${index + 1}-${tokenOffset}-${tok.kind}`
										tokenOffset += tok.text.length
										return (
											<span key={tokKey} className={JSON_TOKEN_CLASSES[tok.kind]}>
												{queryTrimmed ? (
													<HighlightedText text={tok.text} query={queryTrimmed} />
												) : (
													tok.text
												)}
											</span>
										)
									})}
						</span>
					</div>
				)
			})}
		</div>
	)
}

function PlainLinesArtifactView({
	content,
	startLine,
	showLineNumbers,
	wrapLines,
	highlightQuery,
}: {
	content: string
	startLine: number
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
}) {
	const lines = useMemo(() => content.split('\n'), [content])
	if (!showLineNumbers && !highlightQuery.trim()) {
		return (
			<pre
				data-artifact-mode="raw"
				className={cn(
					'p-3 font-mono text-xs leading-relaxed',
					wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
				)}
			>
				{content}
			</pre>
		)
	}
	return (
		<div className="py-1 font-mono text-xs leading-relaxed" data-artifact-mode="raw">
			{lines.map((line, index) => (
				<div
					key={`line-${startLine + index}`}
					className="flex items-stretch px-2 py-px hover:bg-foreground/[0.03]"
				>
					{showLineNumbers && (
						<span className="mr-3 w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right text-[11px] text-muted-foreground/60 tabular-nums">
							{startLine + index}
						</span>
					)}
					<span
						className={cn(
							'min-w-0 flex-1',
							wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
						)}
					>
						<HighlightedText text={line || ' '} query={highlightQuery} />
					</span>
				</div>
			))}
		</div>
	)
}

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
 * Rich artifact preview with auto-detected Unified Diff and pretty-printed JSON rendering,
 * optional line numbers, word wrap toggle, live query highlighting, and one-click download.
 */
export function ArtifactPreview({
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
	const formattedJson = useMemo(
		() => (detectedKind === 'json' ? formatArtifactJson(content) : null),
		[detectedKind, content],
	)
	const canUseRichView =
		(detectedKind === 'diff' && parsedDiff !== null) ||
		(detectedKind === 'json' && Boolean(formattedJson?.valid))

	const [viewMode, setViewMode] = useState<'rich' | 'raw'>('rich')
	const [showLineNumbers, setShowLineNumbers] = useState(true)
	const [wrapLines, setWrapLines] = useState(true)

	const activeRich = canUseRichView && viewMode === 'rich'
	const languageLabel = useMemo(
		() => inferArtifactLanguage({ kind: detectedKind, filename, mediaType, content }),
		[detectedKind, filename, mediaType, content],
	)
	const visibleText = activeRich && formattedJson?.valid ? formattedJson.formatted : content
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
						{highlightQuery.trim() && (
							<Badge variant="secondary" className="text-[10px] tabular-nums">
								{highlightCount} {highlightCount === 1 ? 'highlight' : 'highlights'}
							</Badge>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-1">
						{canUseRichView && (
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
									{detectedKind === 'diff' ? 'Diff' : 'Formatted'}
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
				{activeRich && detectedKind === 'diff' && parsedDiff ? (
					<DiffArtifactView
						lines={parsedDiff.lines}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
					/>
				) : activeRich && detectedKind === 'json' && formattedJson?.valid ? (
					<JsonArtifactView
						formatted={formattedJson.formatted}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
					/>
				) : (
					<PlainLinesArtifactView
						content={content}
						startLine={startLine}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
						highlightQuery={highlightQuery}
					/>
				)}
			</div>
		</div>
	)
}
