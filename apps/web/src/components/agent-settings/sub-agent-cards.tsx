// Presentational delegation summary strip for SubAgentsSection.
import { Badge } from '@/components/ui/badge'
import { type DelegationFleetSummary, formatCompactDurationMs } from '@/lib/multi-agent-ux'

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
