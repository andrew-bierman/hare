// Sub-agent and background tool run rows with a shared 1-second elapsed ticker.
import type { AsyncToolRunInfo } from '@hare/definition'
import type { useAgentToolEvents } from 'agents/react'
import { SquareIcon, XIcon } from 'lucide-react'
import { memo, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { MessageResponse } from '@/components/ai-elements/message'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
	formatElapsedDuration,
	getSecondTickerSnapshot,
	subscribeSecondTicker,
} from '@/lib/tool-call-summary'
import { useHareAgent } from '@/lib/hare-chat'

export type AgentToolRun = ReturnType<
	ReturnType<typeof useAgentToolEvents>['getRunsForToolCall']
>[number]

const noopSubscribe = () => () => {}

const RUN_STATUS_LABELS: Record<AgentToolRun['status'], string> = {
	running: 'Working',
	completed: 'Done',
	error: 'Failed',
	aborted: 'Stopped',
	interrupted: 'Interrupted',
}

/** Status, live progress, text so far and outcome of a sub-agent run, with a Stop button while it runs. */
export const SubAgentRunRow = memo(function SubAgentRunRow({ run }: { run: AgentToolRun }) {
	const { agent } = useHareAgent()
	const [stopping, setStopping] = useState(false)
	const name = typeof run.display?.name === 'string' ? run.display.name : run.agentType
	const running = run.status === 'running'
	const text = run.parts
		.flatMap((part) => ('text' in part && part.type === 'text' ? [String(part.text)] : []))
		.join('\n\n')
		.trim()
	const answer = text || run.summary
	const stop = () => {
		setStopping(true)
		void agent.stub
			.cancelTask(run.runId)
			.catch(() => toast.error(`Could not stop ${name}`))
			.finally(() => setStopping(false))
	}
	return (
		<Task defaultOpen={running || Boolean(run.error)} className="border-t px-3 py-2">
			<div className="flex items-center gap-2">
				<TaskTrigger title={name}>
					<button
						type="button"
						className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs"
					>
						<span className="truncate font-medium">{name}</span>
						<Badge
							variant={
								run.status === 'error' || run.status === 'interrupted' ? 'destructive' : 'secondary'
							}
						>
							{running && <Spinner className="mr-1 size-3" />}
							{RUN_STATUS_LABELS[run.status]}
						</Badge>
						{running && run.progress?.message && (
							<span className="truncate text-muted-foreground">{run.progress.message}</span>
						)}
					</button>
				</TaskTrigger>
				{running && (
					<Button type="button" variant="ghost" size="xs" disabled={stopping} onClick={stop}>
						<SquareIcon className="mr-1 size-3" />
						Stop
					</Button>
				)}
			</div>
			<TaskContent className="mt-1">
				{run.error && (
					<TaskItem className="break-words text-destructive text-xs">{run.error}</TaskItem>
				)}
				{answer && (
					<TaskItem className="max-h-64 overflow-auto break-words text-xs">
						<MessageResponse isAnimating={running}>{answer}</MessageResponse>
					</TaskItem>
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
