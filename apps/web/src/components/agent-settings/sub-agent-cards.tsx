// Presentational delegation summary strip and milestone tag fields for SubAgentsSection.
import { useId, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { type DelegationFleetSummary, formatCompactDurationMs } from '@/lib/multi-agent-ux'
import {
	MAX_MILESTONE_NAMES,
	MILESTONE_MODE_OPTIONS,
	milestoneMode,
	type MilestoneMode,
	milestoneNamesText,
	parseMilestoneNames,
	setMilestoneMode,
	setMilestoneNames,
	type SubAgentEntry,
} from '@/lib/sub-agent-milestones'

/** Presentational delegation fleet health summary strip, exported for direct SSR/unit testing. */
export function SubAgentDelegationSummary({
	summary,
	maxConcurrent,
	maxBudgetMs,
}: {
	summary: DelegationFleetSummary
	maxConcurrent?: number
	maxBudgetMs?: number
}) {
	if (summary.total === 0) return null
	return (
		<div
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs"
			data-sub-agent-delegation-summary
		>
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="font-medium text-foreground tabular-nums">
					{summary.total} / {summary.max} sub-agents
				</span>
				{summary.waitCount > 0 && (
					<Badge variant="secondary" className="tabular-nums">
						{summary.waitCount} wait
					</Badge>
				)}
				{summary.backgroundCount > 0 && (
					<Badge variant="secondary" className="tabular-nums">
						{summary.backgroundCount} background
					</Badge>
				)}
				{summary.totalMilestones > 0 && (
					<Badge variant="outline" className="tabular-nums">
						{summary.totalMilestones} {summary.totalMilestones === 1 ? 'milestone' : 'milestones'}
					</Badge>
				)}
				{summary.pausedCount > 0 && (
					<Badge
						variant="outline"
						className="border-amber-500/50 text-amber-700 tabular-nums dark:text-amber-300"
					>
						{summary.pausedCount} paused
					</Badge>
				)}
				{summary.missingCount > 0 && (
					<Badge variant="destructive" className="tabular-nums">
						{summary.missingCount} unavailable
					</Badge>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-2 text-muted-foreground tabular-nums">
				{typeof maxConcurrent === 'number' && <span>Max {maxConcurrent} concurrent</span>}
				{typeof maxBudgetMs === 'number' && (
					<span>· {formatCompactDurationMs(maxBudgetMs)} budget</span>
				)}
			</div>
		</div>
	)
}

/** Per-entry controls for detached milestone progress reports with live parsed tag preview. */
export function SubAgentMilestonesFields({
	entry,
	name,
	disabled,
	onChange,
}: {
	entry: SubAgentEntry
	name: string
	disabled: boolean
	onChange: (next: SubAgentEntry) => void
}) {
	const namesId = useId()
	const modeId = useId()
	const hintId = useId()
	// Keep the raw text while typing so separators and trailing spaces are not swallowed by parsing.
	const [namesDraft, setNamesDraft] = useState(() => milestoneNamesText(entry))
	const parsedNames = useMemo(() => parseMilestoneNames(namesDraft), [namesDraft])
	const overLimit = parsedNames.length > MAX_MILESTONE_NAMES

	return (
		<div className="basis-full border-t pt-2.5">
			<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_15rem]">
				<Field data-invalid={overLimit || undefined}>
					<div className="flex flex-wrap items-center justify-between gap-1.5">
						<FieldLabel htmlFor={namesId}>Milestone names for {name}</FieldLabel>
						<div className="flex items-center gap-1.5">
							{entry.mode !== 'background' && parsedNames.length > 0 && (
								<Badge variant="outline" className="text-[10px]">
									Used in Background mode
								</Badge>
							)}
							{parsedNames.length > 0 && (
								<Badge
									variant={overLimit ? 'destructive' : 'secondary'}
									className="text-[10px] tabular-nums"
								>
									{parsedNames.length} / {MAX_MILESTONE_NAMES}
								</Badge>
							)}
						</div>
					</div>
					<Input
						id={namesId}
						value={namesDraft}
						placeholder="e.g. research, draft, done"
						disabled={disabled}
						aria-describedby={hintId}
						aria-invalid={overLimit || undefined}
						onChange={(e) => {
							setNamesDraft(e.target.value)
							onChange(setMilestoneNames(entry, e.target.value))
						}}
					/>
					{parsedNames.length > 0 && (
						<div className="flex flex-wrap gap-1 pt-0.5">
							{parsedNames.slice(0, MAX_MILESTONE_NAMES).map((milestone, index) => (
								<Badge
									key={`${milestone}-${index + 1}`}
									variant="outline"
									className="font-mono text-[10px]"
								>
									{milestone}
								</Badge>
							))}
							{overLimit && (
								<Badge variant="destructive" className="text-[10px]">
									+{parsedNames.length - MAX_MILESTONE_NAMES} over limit
								</Badge>
							)}
						</div>
					)}
					<FieldDescription id={hintId}>
						Comma or newline separated, up to 20. Leave empty to turn milestones off; used by
						background runs.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={modeId}>Milestone mode for {name}</FieldLabel>
					<Select
						value={milestoneMode(entry)}
						onValueChange={(mode) => onChange(setMilestoneMode(entry, mode as MilestoneMode))}
						disabled={disabled}
					>
						<SelectTrigger id={modeId} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{MILESTONE_MODE_OPTIONS.map((m) => (
								<SelectItem key={m.value} value={m.value}>
									{m.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>
						Narrate as a status line or react as a new turn when a milestone is reported.
					</FieldDescription>
				</Field>
			</div>
		</div>
	)
}
