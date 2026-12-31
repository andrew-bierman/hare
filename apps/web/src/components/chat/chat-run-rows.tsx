// Sub-agent and background tool run rows with live progress bars, durable milestone chips,
// streamed activity previews, Stop/Cancel controls, rich artifact inspection, and a shared 1-second elapsed ticker.
import type { AsyncToolRunInfo } from '@hare/definition'
import type { useAgentToolEvents } from 'agents/react'
import {
	CheckCircle2Icon,
	CheckIcon,
	CopyIcon,
	FileCode2Icon,
	SquareIcon,
	WrenchIcon,
	XIcon,
} from 'lucide-react'
import { memo, useMemo, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { MessageResponse } from '@/components/ai-elements/message'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { ArtifactPreview } from '@/components/artifact-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import {
	extractSubAgentStreamPreview,
	formatProgressPercent,
	isRichPreviewableText,
	sortedRunMilestones,
} from '@/lib/chat-run-ux'
import { toolTitle } from '@/lib/chat-view'
import { useHareAgent } from '@/lib/hare-chat'
import { plainError } from '@/lib/plain-error'
import {
	formatElapsedDuration,
	getSecondTickerSnapshot,
	summarizeToolInput,
	subscribeSecondTicker,
} from '@/lib/tool-call-summary'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

export type AgentToolRun = ReturnType<
	ReturnType<typeof useAgentToolEvents>['getRunsForToolCall']
>[number]

const BACKGROUND_STATUS_LABELS: Record<AsyncToolRunInfo['status'], string> = {
	running: 'Working',
	completed: 'Done',
	failed: 'Failed',
	timed_out: 'Took too long',
	cancelled: 'Stopped',
}

const noopSubscribe = () => () => {}

const RUN_STATUS_LABELS: Record<AgentToolRun['status'], string> = {
	running: 'Working',
	completed: 'Done',
	error: 'Failed',
	aborted: 'Stopped',
	interrupted: 'Interrupted',
}

function RunOutputBody({
	text,
	error,
	toolName,
	id,
	markdown = false,
	animating = false,
}: {
	text?: string | null
	error?: string | null
	toolName: string
	id: string
	markdown?: boolean
	animating?: boolean
}) {
	const { copied, copy } = useCopyFeedback<'summary' | 'error'>()
	const canInspectRich = useMemo(
		() => (!animating ? isRichPreviewableText(text) : false),
		[animating, text],
	)
	const [inspectRich, setInspectRich] = useState(false)
	const errorSummary = error ? plainError(error) : null

	return (
		<>
			{error && errorSummary && (
				<TaskItem className="flex flex-col gap-1.5 text-destructive text-xs">
					<div className="flex items-start justify-between gap-2">
						<span className="min-w-0 break-words">{errorSummary}</span>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							className="h-6 shrink-0 px-1.5 text-[11px]"
							onClick={() => void copy(error, { key: 'error' })}
						>
							{copied === 'error' ? (
								<CheckIcon className="size-3" />
							) : (
								<CopyIcon className="size-3" />
							)}
							<span>{copied === 'error' ? 'Copied' : 'Copy error'}</span>
						</Button>
					</div>
					{error.trim() !== '' && error !== errorSummary && (
						<Collapsible>
							<CollapsibleTrigger asChild>
								<Button size="xs" variant="link" className="h-auto px-0 text-xs">
									Details
								</Button>
							</CollapsibleTrigger>
							<CollapsibleContent>
								<p className="mt-1 font-mono text-xs wrap-anywhere">{error}</p>
							</CollapsibleContent>
						</Collapsible>
					)}
				</TaskItem>
			)}
			{text && (
				<TaskItem className="flex flex-col gap-1.5 text-xs">
					{!animating && (
						<div className="flex flex-wrap items-center justify-end gap-1">
							{canInspectRich && (
								<Button
									type="button"
									variant={inspectRich ? 'secondary' : 'ghost'}
									size="xs"
									className="h-6 px-1.5 text-[11px]"
									aria-pressed={inspectRich}
									onClick={() => setInspectRich((prev) => !prev)}
								>
									<FileCode2Icon className="size-3" />
									<span>{inspectRich ? 'Plain text' : 'Inspect'}</span>
								</Button>
							)}
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="h-6 px-1.5 text-[11px]"
								onClick={() => void copy(text, { key: 'summary' })}
							>
								{copied === 'summary' ? (
									<CheckIcon className="size-3" />
								) : (
									<CopyIcon className="size-3" />
								)}
								<span>{copied === 'summary' ? 'Copied' : 'Copy result'}</span>
							</Button>
						</div>
					)}
					{inspectRich && canInspectRich ? (
						<ArtifactPreview
							content={text}
							toolName={toolName}
							id={id}
							className="max-h-72 overflow-hidden rounded-md border bg-muted/30"
						/>
					) : markdown ? (
						<div className="max-h-64 overflow-y-auto overflow-x-hidden wrap-anywhere">
							<MessageResponse isAnimating={animating}>{text}</MessageResponse>
						</div>
					) : (
						<div className="whitespace-pre-wrap wrap-anywhere">{text}</div>
					)}
				</TaskItem>
			)}
		</>
	)
}

/** A run stored before previews held only the task has the whole envelope, IDs included. */
function taskPreview(preview: unknown) {
	return preview && typeof preview === 'object' && '__hareSubAgent' in preview && 'task' in preview
		? preview.task
		: preview
}

/** Presentational sub-agent row exported for unit tests without a live HareAgentProvider. */
export const SubAgentRunRowView = memo(function SubAgentRunRowView({
	run,
	stopping = false,
	onStop,
}: {
	run: AgentToolRun
	stopping?: boolean
	onStop?: () => void
}) {
	const name = typeof run.display?.name === 'string' ? run.display.name : run.agentType
	const running = run.status === 'running'
	const text = run.parts
		.flatMap((part) => ('text' in part && part.type === 'text' ? [String(part.text)] : []))
		.join('\n\n')
		.trim()
	const answer = text || run.summary
	const percent = formatProgressPercent(run.progress?.fraction)
	const progressLabel = [
		run.progress?.phase,
		run.progress?.message,
		percent !== null ? `${percent}%` : undefined,
	]
		.filter(Boolean)
		.join(' · ')
	const milestones = useMemo(() => sortedRunMilestones(run.milestones), [run.milestones])
	const streamPreview = useMemo(
		() => (running ? extractSubAgentStreamPreview(run.parts) : null),
		[run.parts, running],
	)
	const inputSummary = useMemo(
		() => summarizeToolInput(taskPreview(run.inputPreview)),
		[run.inputPreview],
	)

	return (
		<Task defaultOpen={running || Boolean(run.error)} className="border-t px-3 py-2">
			<div className="flex items-center gap-2">
				<TaskTrigger title={name}>
					<button
						type="button"
						className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-left text-xs"
					>
						<span className="min-w-0 max-w-full font-medium wrap-anywhere">{name}</span>
						<Badge
							variant={
								run.status === 'error' || run.status === 'interrupted' ? 'destructive' : 'secondary'
							}
						>
							{running && <Spinner className="mr-1 size-3" />}
							{RUN_STATUS_LABELS[run.status]}
						</Badge>
						{run.status === 'interrupted' && run.childStillRunning && (
							<Badge variant="outline" className="font-normal text-[10px]">
								Still running in background
							</Badge>
						)}
						{percent !== null && running && (
							<span className="text-muted-foreground tabular-nums">{percent}%</span>
						)}
						{milestones.length > 0 && (
							<Badge variant="outline" className="font-normal text-[10px] tabular-nums">
								{milestones.length} {milestones.length === 1 ? 'milestone' : 'milestones'}
							</Badge>
						)}
						{running && run.progress?.message && (
							<span className="min-w-0 max-w-full text-muted-foreground wrap-anywhere">
								{run.progress.message}
							</span>
						)}
					</button>
				</TaskTrigger>
				{running && onStop && (
					<Button type="button" variant="ghost" size="xs" disabled={stopping} onClick={onStop}>
						<SquareIcon className="mr-1 size-3" />
						Stop
					</Button>
				)}
			</div>
			<TaskContent className="mt-1.5 space-y-1.5">
				{inputSummary && inputSummary !== name && (
					<TaskItem className="text-muted-foreground text-xs wrap-anywhere">
						{inputSummary}
					</TaskItem>
				)}
				{(progressLabel || percent !== null) && (
					<TaskItem className="flex flex-col gap-1 text-xs">
						{progressLabel && (
							<span className="text-muted-foreground wrap-anywhere">{progressLabel}</span>
						)}
						{percent !== null && (
							<div
								role="progressbar"
								aria-label={`${name} progress`}
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={percent}
								className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
							>
								<div
									className="h-full rounded-full bg-primary transition-[width] duration-300"
									style={{ width: `${percent}%` }}
								/>
							</div>
						)}
					</TaskItem>
				)}
				{milestones.length > 0 && (
					<TaskItem className="flex flex-wrap items-center gap-1 text-xs" data-subagent-milestones>
						{milestones.map((milestone) => (
							<Badge
								key={`${milestone.sequence}-${milestone.name}`}
								variant="secondary"
								className="h-auto max-w-full gap-1 whitespace-normal font-normal text-[11px] wrap-anywhere"
							>
								<CheckCircle2Icon className="size-3 shrink-0 text-emerald-700 dark:text-emerald-400" />
								<span>{milestone.name}</span>
							</Badge>
						))}
					</TaskItem>
				)}
				{streamPreview && streamPreview.toolCallCount > 0 && (
					<TaskItem className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
						<WrenchIcon className="size-3" />
						<span>
							{streamPreview.toolCallCount} {streamPreview.toolCallCount === 1 ? 'step' : 'steps'}
						</span>
					</TaskItem>
				)}
				<RunOutputBody
					text={answer}
					error={run.error}
					toolName={name}
					id={run.runId}
					markdown
					animating={running}
				/>
			</TaskContent>
		</Task>
	)
})

/** Status, live progress, milestones, text so far and outcome of a sub-agent run, with a Stop button while it runs. */
export const SubAgentRunRow = memo(function SubAgentRunRow({ run }: { run: AgentToolRun }) {
	const { agent } = useHareAgent()
	const [stopping, setStopping] = useState(false)
	const name = typeof run.display?.name === 'string' ? run.display.name : run.agentType
	const stop = () => {
		setStopping(true)
		void agent.stub
			.cancelTask(run.runId)
			.catch(() => toast.error(`Could not stop ${name}`))
			.finally(() => setStopping(false))
	}
	return <SubAgentRunRowView run={run} stopping={stopping} onStop={stop} />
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
	const taskName = toolTitle(run.toolName)
	const elapsed = formatElapsedDuration((run.endedAt ?? now) - run.startedAt)
	const isError =
		run.status === 'failed' || run.status === 'timed_out' || run.status === 'cancelled'
	return (
		<Task defaultOpen={running || Boolean(run.error)} className="border-t pt-2">
			<TaskTrigger title={taskName}>
				<div className="flex w-full cursor-pointer items-center justify-between gap-2 text-xs">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
						<span className="min-w-0 max-w-full font-medium wrap-anywhere">{taskName}</span>
						<Badge variant={isError ? 'destructive' : 'secondary'}>
							{running && <Spinner className="mr-1 size-3" />}
							{BACKGROUND_STATUS_LABELS[run.status]}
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
				<RunOutputBody
					text={run.status === 'completed' ? run.summary : undefined}
					error={run.error}
					toolName={run.toolName}
					id={run.handleId}
				/>
				{run.status === 'timed_out' && !run.error && (
					<TaskItem className="text-destructive text-xs">It ran out of time.</TaskItem>
				)}
			</TaskContent>
		</Task>
	)
})
