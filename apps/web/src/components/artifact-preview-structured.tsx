// Structured subviews for ArtifactPreview: RFC-4180 CSV/TSV data table and severity-filtered log viewer.
import { memo, useMemo } from 'react'
import { HighlightedText, type RegisterRowRef } from '@/components/artifact-preview-views'
import { Button } from '@/components/ui/button'
import {
	type AnalyzedLogLine,
	filterLogLines,
	type LogLevel,
	type LogLevelFilter,
	type LogSummary,
	type ParsedTableArtifact,
} from '@/lib/artifact-inspector'
import { cn } from '@/lib/utils'

const LOG_ROW_CLASSES: Record<LogLevel, string> = {
	error: 'border-l-2 border-l-rose-500 bg-rose-500/10 text-rose-950 dark:text-rose-100',
	warn: 'border-l-2 border-l-amber-500 bg-amber-500/10 text-amber-950 dark:text-amber-100',
	info: 'border-l-2 border-l-sky-500/60',
	debug: 'border-l-2 border-l-transparent text-muted-foreground',
	other: 'border-l-2 border-l-transparent',
}

const LOG_BADGE_CLASSES: Record<LogLevel, string> = {
	error: 'text-rose-700 dark:text-rose-300',
	warn: 'text-amber-700 dark:text-amber-300',
	info: 'text-sky-700 dark:text-sky-300',
	debug: 'text-muted-foreground/70',
	other: 'text-muted-foreground/40',
}

const LOG_SHORT_LABELS: Record<LogLevel, string> = {
	error: 'ERR',
	warn: 'WRN',
	info: 'INF',
	debug: 'DBG',
	other: '',
}

export const TableArtifactView = memo(function TableArtifactView({
	table,
	highlightQuery,
}: {
	table: ParsedTableArtifact
	highlightQuery: string
}) {
	return (
		<div
			className="text-xs"
			data-artifact-mode="table"
			role="region"
			aria-label="Tabular data preview"
		>
			<table className="w-full border-collapse text-left font-mono">
				<thead className="sticky top-0 z-10 bg-muted/95 text-[11px] text-muted-foreground backdrop-blur-xs">
					<tr className="border-b">
						<th className="w-10 select-none border-r px-2 py-1.5 text-right font-normal tabular-nums">
							#
						</th>
						{table.headers.map((header, colIdx) => (
							<th
								key={`h-${colIdx + 1}-${header}`}
								className="border-r px-2.5 py-1.5 font-semibold text-foreground last:border-r-0"
							>
								<HighlightedText text={header} query={highlightQuery} />
							</th>
						))}
					</tr>
				</thead>
				<tbody className="divide-y">
					{table.rows.map((cells, rowIdx) => (
						<tr key={`r-${rowIdx + 1}`} className="hover:bg-foreground/[0.03]">
							<td className="select-none border-r px-2 py-1 text-right text-[11px] text-muted-foreground/60 tabular-nums">
								{rowIdx + 1}
							</td>
							{cells.map((cell, colIdx) => (
								<td
									key={`c-${rowIdx + 1}-${colIdx + 1}`}
									className="max-w-72 truncate border-r px-2.5 py-1 last:border-r-0"
									title={cell}
								>
									<HighlightedText text={cell} query={highlightQuery} />
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{table.truncated && (
				<p className="border-t bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground">
					Showing first {table.rows.length.toLocaleString()} of {table.totalRows.toLocaleString()}{' '}
					rows. Switch to Raw or Download for the complete dataset.
				</p>
			)}
		</div>
	)
})

export const LogArtifactView = memo(function LogArtifactView({
	lines,
	summary,
	logFilter,
	onLogFilterChange,
	showLineNumbers,
	wrapLines,
	highlightQuery,
	activeMatchLineIndex,
	registerRowRef,
}: {
	lines: readonly AnalyzedLogLine[]
	summary: LogSummary
	logFilter: LogLevelFilter
	onLogFilterChange: (next: LogLevelFilter) => void
	showLineNumbers: boolean
	wrapLines: boolean
	highlightQuery: string
	activeMatchLineIndex: number | null
	registerRowRef: RegisterRowRef
}) {
	const visibleLines = useMemo(() => filterLogLines(lines, logFilter), [lines, logFilter])
	const showFilterBar = summary.errors > 0 || summary.warnings > 0
	const wrapClass = wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'

	return (
		<div
			className="font-mono text-xs leading-relaxed"
			data-artifact-mode="log"
			role="region"
			aria-label="Structured log preview"
		>
			{showFilterBar && (
				<div
					className="sticky top-0 z-10 flex flex-wrap items-center gap-1.5 border-b bg-muted/90 px-2.5 py-1.5 backdrop-blur-xs"
					role="group"
					aria-label="Filter log lines by severity"
				>
					<Button
						type="button"
						size="xs"
						variant={logFilter === 'all' ? 'secondary' : 'ghost'}
						aria-pressed={logFilter === 'all'}
						onClick={() => onLogFilterChange('all')}
					>
						All ({lines.length})
					</Button>
					{summary.errors > 0 && (
						<Button
							type="button"
							size="xs"
							variant={logFilter === 'error' ? 'secondary' : 'ghost'}
							aria-pressed={logFilter === 'error'}
							className="text-rose-700 dark:text-rose-300"
							onClick={() => onLogFilterChange('error')}
						>
							Errors ({summary.errors})
						</Button>
					)}
					{summary.warnings > 0 && (
						<Button
							type="button"
							size="xs"
							variant={logFilter === 'warn' ? 'secondary' : 'ghost'}
							aria-pressed={logFilter === 'warn'}
							className="text-amber-700 dark:text-amber-300"
							onClick={() => onLogFilterChange('warn')}
						>
							Warnings ({summary.warnings})
						</Button>
					)}
				</div>
			)}
			{visibleLines.map((line, index) => {
				const isActiveMatch = activeMatchLineIndex === index
				return (
					<div
						key={`log-${line.lineNumber}`}
						ref={(el) => registerRowRef(index, el)}
						data-log-level={line.level}
						data-active-match={isActiveMatch ? 'true' : undefined}
						className={cn(
							'flex items-stretch px-2 py-px hover:bg-foreground/[0.03]',
							LOG_ROW_CLASSES[line.level],
							isActiveMatch && 'ring-1 ring-inset ring-amber-500/80',
						)}
					>
						{showLineNumbers && (
							<span className="mr-2 w-10 shrink-0 select-none border-r border-border/50 pr-2 text-right text-[11px] text-muted-foreground/60 tabular-nums">
								{line.lineNumber}
							</span>
						)}
						<span
							className={cn(
								'mr-2 w-7 shrink-0 select-none text-[10px] font-semibold',
								LOG_BADGE_CLASSES[line.level],
							)}
						>
							{LOG_SHORT_LABELS[line.level]}
						</span>
						<span className={cn('min-w-0 flex-1', wrapClass)}>
							<HighlightedText text={line.text || ' '} query={highlightQuery} />
						</span>
					</div>
				)
			})}
		</div>
	)
})
