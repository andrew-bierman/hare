// Line-oriented subviews for ArtifactPreview: unified diff with multi-file jump bar,
// memoized JSON syntax lines, and plain-text lines with jump-to-match focus.
import { memo, useMemo } from 'react'
import type { DiffFileJump } from '@/lib/artifact-inspector'
import {
	type JsonTokenKind,
	type ParsedDiffLine,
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

const LINE_GUTTER_CLASS =
	'mr-3 w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right text-[11px] text-muted-foreground/60 tabular-nums'

const WRAP_CLASS = {
	true: 'whitespace-pre-wrap break-words',
	false: 'whitespace-pre',
} as const

export type RegisterRowRef = (index: number, el: HTMLDivElement | null) => void

export function HighlightedText({ text, query }: { text: string; query: string }) {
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

const DIFF_ROW_CLASSES: Record<ParsedDiffLine['kind'], string> = {
	add: 'bg-emerald-500/12 text-emerald-950 dark:bg-emerald-500/15 dark:text-emerald-100',
	remove: 'bg-rose-500/12 text-rose-950 dark:bg-rose-500/15 dark:text-rose-100',
	hunk: 'bg-sky-500/10 text-sky-900 dark:bg-sky-500/15 dark:text-sky-200',
	'file-header': 'bg-muted/80 font-semibold text-foreground',
	meta: 'text-muted-foreground italic',
	context: '',
}

const DIFF_SIGN_CLASSES: Record<ParsedDiffLine['kind'], string> = {
	add: 'text-emerald-700 dark:text-emerald-400',
	remove: 'text-rose-700 dark:text-rose-400',
	hunk: 'text-sky-700 dark:text-sky-400',
	'file-header': 'text-muted-foreground/60',
	meta: 'text-muted-foreground/60',
	context: 'text-muted-foreground/60',
}

export const DiffArtifactView = memo(function DiffArtifactView({
	lines,
	diffFiles,
	showLineNumbers,
	wrapLines,
	highlightQuery,
	activeMatchLineIndex,
	onJumpToLine,
	registerRowRef,
}: {
	lines: readonly ParsedDiffLine[]
	diffFiles: readonly DiffFileJump[]
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
	activeMatchLineIndex: number | null
	onJumpToLine: (lineIndex: number) => void
	registerRowRef: RegisterRowRef
}) {
	return (
		<div
			className="font-mono text-xs leading-relaxed"
			data-artifact-mode="diff"
			role="region"
			aria-label="Unified diff preview"
		>
			{diffFiles.length > 1 && (
				<div
					className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b bg-muted/90 px-2 py-1.5 backdrop-blur-xs"
					role="navigation"
					aria-label="Jump to diff file"
				>
					{diffFiles.map((file) => (
						<button
							key={`${file.lineIndex}-${file.path}`}
							type="button"
							title={file.path}
							onClick={() => onJumpToLine(file.lineIndex)}
							className="inline-flex items-center gap-1 rounded border bg-background px-1.5 py-0.5 text-[11px] text-foreground transition-colors hover:bg-accent"
						>
							<span className="max-w-44 truncate">{file.shortName}</span>
							{file.additions > 0 && (
								<span className="text-emerald-700 tabular-nums dark:text-emerald-400">
									+{file.additions}
								</span>
							)}
							{file.deletions > 0 && (
								<span className="text-rose-700 tabular-nums dark:text-rose-400">
									-{file.deletions}
								</span>
							)}
						</button>
					))}
				</div>
			)}
			{lines.map((line, index) => {
				const isActiveMatch = activeMatchLineIndex === index
				return (
					<div
						key={`diff-${index + 1}-${line.kind}-${line.oldLine ?? 'x'}-${line.newLine ?? 'x'}`}
						ref={(el) => registerRowRef(index, el)}
						data-diff-line-kind={line.kind}
						data-active-match={isActiveMatch ? 'true' : undefined}
						className={cn(
							'flex items-stretch gap-0 px-2 py-px hover:bg-foreground/[0.03]',
							DIFF_ROW_CLASSES[line.kind],
							isActiveMatch && 'ring-1 ring-inset ring-amber-500/80',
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
								DIFF_SIGN_CLASSES[line.kind],
							)}
						>
							{line.kind === 'add' || line.kind === 'remove' ? line.prefix : ''}
						</span>
						<span
							className={cn(
								'min-w-0 flex-1 pl-1',
								WRAP_CLASS[String(wrapLines) as 'true' | 'false'],
							)}
						>
							<HighlightedText text={line.text || ' '} query={highlightQuery} />
						</span>
					</div>
				)
			})}
		</div>
	)
})

export const JsonArtifactView = memo(function JsonArtifactView({
	formatted,
	showLineNumbers,
	wrapLines,
	highlightQuery,
	activeMatchLineIndex,
	registerRowRef,
}: {
	formatted: string
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
	activeMatchLineIndex: number | null
	registerRowRef: RegisterRowRef
}) {
	const tokenizedLines = useMemo(
		() => formatted.split('\n').map((line) => tokenizeJsonLine(line)),
		[formatted],
	)
	const queryTrimmed = highlightQuery.trim()
	return (
		<div
			className="font-mono text-xs leading-relaxed"
			data-artifact-mode="json"
			role="region"
			aria-label="Formatted JSON preview"
		>
			{tokenizedLines.map((tokens, index) => {
				let tokenOffset = 0
				const isActiveMatch = activeMatchLineIndex === index
				return (
					<div
						key={`json-${index + 1}`}
						ref={(el) => registerRowRef(index, el)}
						data-active-match={isActiveMatch ? 'true' : undefined}
						className={cn(
							'flex items-stretch px-2 py-px hover:bg-foreground/[0.03]',
							isActiveMatch && 'bg-amber-500/10 ring-1 ring-inset ring-amber-500/80',
						)}
					>
						{showLineNumbers && <span className={LINE_GUTTER_CLASS}>{index + 1}</span>}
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
})

export const PlainLinesArtifactView = memo(function PlainLinesArtifactView({
	lines,
	content,
	startLine,
	showLineNumbers,
	wrapLines,
	highlightQuery,
	activeMatchLineIndex,
	registerRowRef,
}: {
	lines: readonly string[]
	content: string
	startLine: number
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
	activeMatchLineIndex: number | null
	registerRowRef: RegisterRowRef
}) {
	const wrapClass = wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
	if (!showLineNumbers && !highlightQuery.trim()) {
		return (
			<pre
				data-artifact-mode="raw"
				className={cn('p-3 font-mono text-xs leading-relaxed', wrapClass)}
			>
				{content}
			</pre>
		)
	}
	return (
		<div className="py-1 font-mono text-xs leading-relaxed" data-artifact-mode="raw">
			{lines.map((line, index) => {
				const isActiveMatch = activeMatchLineIndex === index
				return (
					<div
						key={`line-${startLine + index}`}
						ref={(el) => registerRowRef(index, el)}
						data-active-match={isActiveMatch ? 'true' : undefined}
						className={cn(
							'flex items-stretch px-2 py-px hover:bg-foreground/[0.03]',
							isActiveMatch && 'bg-amber-500/10 ring-1 ring-inset ring-amber-500/80',
						)}
					>
						{showLineNumbers && <span className={LINE_GUTTER_CLASS}>{startLine + index}</span>}
						<span className={cn('min-w-0 flex-1', wrapClass)}>
							<HighlightedText text={line || ' '} query={highlightQuery} />
						</span>
					</div>
				)
			})}
		</div>
	)
})
