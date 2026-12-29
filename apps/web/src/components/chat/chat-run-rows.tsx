// Sub-agent and background tool run rows with a shared 1-second elapsed ticker.
import type { AsyncToolRunInfo } from '@hare/definition'
import type { useAgentToolEvents } from 'agents/react'
import { XIcon } from 'lucide-react'
import { memo, useState, useSyncExternalStore } from 'react'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
	formatElapsedDuration,
	getSecondTickerSnapshot,
	subscribeSecondTicker,
} from '@/lib/tool-call-summary'

export type AgentToolRun = ReturnType<
	ReturnType<typeof useAgentToolEvents>['getRunsForToolCall']
>[number]

const noopSubscribe = () => () => {}

/** Status, live progress, and outcome of a sub-agent run attached to a parent tool call. */
export const SubAgentRunRow = memo(function SubAgentRunRow({ run }: { run: AgentToolRun }) {
	const name = typeof run.display?.name === 'string' ? run.display.name : run.agentType
	const progressText = [
		run.progress?.phase,
		run.progress?.message,
		typeof run.progress?.fraction === 'number'
			? `${Math.round(run.progress.fraction * 100)}%`
			: undefined,
	]
		.filter(Boolean)
		.join(' · ')
	return (
		<Task defaultOpen={run.status === 'running' || Boolean(run.error)} className="border-t pt-2">
			<TaskTrigger title={name}>
				<div className="flex w-full cursor-pointer items-center gap-2 text-xs">
					<span className="font-medium">{name}</span>
					<Badge
						variant={
							run.status === 'error' || run.status === 'interrupted' ? 'destructive' : 'secondary'
						}
					>
						{run.status === 'running' && <Spinner className="mr-1 size-3" />}
						{run.status}
						{run.reason ? ` (${run.reason})` : ''}
					</Badge>
				</div>
			</TaskTrigger>
			<TaskContent className="mt-1">
				{progressText && <TaskItem className="text-xs">{progressText}</TaskItem>}
				{run.error && (
					<TaskItem className="break-words text-destructive text-xs">{run.error}</TaskItem>
				)}
				{run.status === 'completed' && run.summary && (
					<TaskItem className="whitespace-pre-wrap break-words text-xs">{run.summary}</TaskItem>
				)}
			</TaskContent>
		</Task>
	)
})

/** Status, elapsed timer, cancel action, and late result/error of a background tool run (`#706`). */
export const BackgroundRunRow = memo(function BackgroundRunRow({
	run,
	onCancel,
}: {
	run: AsyncToolRunInfo
	onCancel: (handleId: string) => Promise<unknown>
}) {
	const running = run.status === 'running'
	const now = useSyncExternalStore(
		running ? subscribeSecondTicker : noopSubscribe,
		getSecondTickerSnapshot,
		() => run.startedAt,
	)
	const [cancelling, setCancelling] = useState(false)
	const elapsed = formatElapsedDuration((run.endedAt ?? now) - run.startedAt)
	const isError =
		run.status === 'failed' || run.status === 'timed_out' || run.status === 'cancelled'
	return (
		<Task defaultOpen={running || Boolean(run.error)} className="border-t pt-2">
			<TaskTrigger title={run.toolName}>
				<div className="flex w-full cursor-pointer items-center justify-between gap-2 text-xs">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate font-medium">{run.toolName}</span>
						<Badge variant={isError ? 'destructive' : 'secondary'}>
							{running && <Spinner className="mr-1 size-3" />}
							{run.status}
						</Badge>
						<span className="text-muted-foreground tabular-nums">{elapsed}</span>
					</div>
					{running && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={cancelling}
							onClick={(e) => {
								e.stopPropagation()
								setCancelling(true)
								void onCancel(run.handleId).finally(() => setCancelling(false))
							}}
						>
							<XIcon className="mr-1 size-3" />
							Cancel
						</Button>
					)}
				</div>
			</TaskTrigger>
			<TaskContent className="mt-1">
				{run.error && (
					<TaskItem className="break-words text-destructive text-xs">{run.error}</TaskItem>
				)}
				{run.status === 'completed' && run.summary && (
					<TaskItem className="whitespace-pre-wrap break-words text-xs">{run.summary}</TaskItem>
				)}
				{run.status === 'timed_out' && !run.error && (
					<TaskItem className="text-destructive text-xs">
						Timed out after reaching its budget.
					</TaskItem>
				)}
			</TaskContent>
		</Task>
	)
})
