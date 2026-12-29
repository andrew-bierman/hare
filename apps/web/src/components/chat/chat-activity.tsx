import type { AsyncToolRunInfo } from '@hare/definition'
import type { useAgentToolEvents } from 'agents/react'
import { isReasoningUIPart, isToolUIPart, type UIMessage } from 'ai'
import { WrenchIcon, XIcon } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import {
	ChainOfThought,
	ChainOfThoughtContent,
	ChainOfThoughtHeader,
	ChainOfThoughtStep,
} from '@/components/ai-elements/chain-of-thought'
import {
	Confirmation,
	ConfirmationAccepted,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationRejected,
	ConfirmationRequest,
	ConfirmationTitle,
} from '@/components/ai-elements/confirmation'
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import {
	Tool,
	ToolContent,
	ToolHeader,
	ToolInput,
	ToolOutput,
	type ToolProps,
} from '@/components/ai-elements/tool'
import { PausedCodeRun } from '@/components/paused-code-run'
import { VaultedToolOutputControl } from '@/components/tool-output-viewer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { groupMessageParts } from '@/lib/chat-view'
import { codeRun, toolBadgeState, toolTitle } from '@/lib/chat-view'

export type AgentToolRun = ReturnType<
	ReturnType<typeof useAgentToolEvents>['getRunsForToolCall']
>[number]

export function Note({ children }: { children: React.ReactNode }) {
	return <p className="text-center text-muted-foreground text-xs">{children}</p>
}

export const ChatToolPartCard = memo(function ChatToolPartCard({
	part,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	part: Extract<UIMessage['parts'][number], { toolCallId: string }>
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const title = part.type === 'dynamic-tool' ? toolTitle(part.toolName) : toolTitle(part.type)
	const approval = part.approval
	const runs = getRunsForToolCall(part.toolCallId)
	const asyncRuns = getAsyncRunsForToolCall(part.toolCallId)
	const code = codeRun(part)
	const badge = toolBadgeState(part)
	return (
		<ToolCard
			needsAttention={
				part.state === 'approval-requested' ||
				runs.some((r) => r.status === 'running') ||
				asyncRuns.some((r) => r.status === 'running')
			}
		>
			{part.type === 'dynamic-tool' ? (
				<ToolHeader type={part.type} state={badge} toolName={part.toolName} title={title} />
			) : (
				<ToolHeader type={part.type} state={badge} title={title} />
			)}
			{code?.status === 'paused' && <PausedCodeRun executionId={code.executionId} />}
			<ToolContent>
				<ToolInput input={part.input} />
				{runs.map((run) => (
					<SubAgentRunRow key={run.runId} run={run} />
				))}
				{asyncRuns.map((run) => (
					<BackgroundRunRow key={run.handleId} run={run} onCancel={onCancelAsyncTool} />
				))}
				{approval && (
					<Confirmation approval={approval} state={part.state}>
						<ConfirmationTitle>
							<ConfirmationRequest>Allow {title} to run?</ConfirmationRequest>
							<ConfirmationAccepted>Approved</ConfirmationAccepted>
							<ConfirmationRejected>Denied</ConfirmationRejected>
						</ConfirmationTitle>
						<ConfirmationActions>
							<ConfirmationAction
								variant="outline"
								onClick={() => onApprovalResponse({ id: approval.id, approved: false })}
							>
								Deny
							</ConfirmationAction>
							<ConfirmationAction
								variant="default"
								onClick={() => onApprovalResponse({ id: approval.id, approved: true })}
							>
								Approve
							</ConfirmationAction>
						</ConfirmationActions>
					</Confirmation>
				)}
				{code?.status !== 'paused' && (
					<>
						<ToolOutput output={part.output} errorText={part.errorText} />
						<VaultedToolOutputControl output={part.output} />
					</>
				)}
			</ToolContent>
		</ToolCard>
	)
})

export const ChatActivityBlock = memo(function ChatActivityBlock({
	messageId,
	totalParts,
	entries,
	streaming,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	messageId: string
	totalParts: number
	entries: Extract<ReturnType<typeof groupMessageParts>[number], { kind: 'activity' }>['entries']
	streaming: boolean
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const reasoningCount = entries.filter((e) => isReasoningUIPart(e.part)).length
	const toolCount = entries.filter((e) => isToolUIPart(e.part)).length
	const hasRunning = entries.some(
		(e) =>
			(isReasoningUIPart(e.part) && streaming && e.index === totalParts - 1) ||
			(isToolUIPart(e.part) &&
				(getRunsForToolCall(e.part.toolCallId).some((r) => r.status === 'running') ||
					getAsyncRunsForToolCall(e.part.toolCallId).some((r) => r.status === 'running'))),
	)
	const summaryParts = [
		reasoningCount > 0 ? (hasRunning ? 'Thinking' : 'Reasoning') : null,
		toolCount > 0 ? `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}` : null,
	].filter(Boolean)
	const headerLabel = summaryParts.join(' · ') || 'Activity'
	return (
		<ChainOfThought defaultOpen={hasRunning}>
			<ChainOfThoughtHeader>{headerLabel}</ChainOfThoughtHeader>
			<ChainOfThoughtContent>
				{entries.map(({ part, index }) => {
					const key = `${messageId}-${index}`
					if (isReasoningUIPart(part)) {
						return (
							<Reasoning key={key} isStreaming={streaming && index === totalParts - 1}>
								<ReasoningTrigger />
								<ReasoningContent>{part.text}</ReasoningContent>
							</Reasoning>
						)
					}
					if (isToolUIPart(part)) {
						return (
							<ChainOfThoughtStep
								key={key}
								icon={WrenchIcon}
								label={
									<ChatToolPartCard
										part={part}
										onApprovalResponse={onApprovalResponse}
										getRunsForToolCall={getRunsForToolCall}
										getAsyncRunsForToolCall={getAsyncRunsForToolCall}
										onCancelAsyncTool={onCancelAsyncTool}
									/>
								}
								status={
									part.state === 'output-available' || part.state === 'output-error'
										? 'complete'
										: 'active'
								}
							/>
						)
					}
					if (part.type === 'data-agent-progress') {
						const data = (
							part as { data?: { message?: string; phase?: string; fraction?: number } }
						).data
						const text =
							[
								data?.phase,
								data?.message,
								typeof data?.fraction === 'number'
									? `${Math.round(data.fraction * 100)}%`
									: undefined,
							]
								.filter(Boolean)
								.join(' · ') || 'Working…'
						return <ChainOfThoughtStep key={key} label={text} status="active" />
					}
					return null
				})}
			</ChainOfThoughtContent>
		</ChainOfThought>
	)
})

function ToolCard({ needsAttention, ...props }: ToolProps & { needsAttention: boolean }) {
	const [state, setState] = useState(() => ({ open: needsAttention, needed: needsAttention }))
	if (state.needed !== needsAttention) {
		setState({ open: needsAttention ? true : state.open, needed: needsAttention })
	}
	return (
		<Tool
			open={state.open}
			onOpenChange={(next) => setState((prev) => ({ ...prev, open: next }))}
			{...props}
		/>
	)
}

/** Status, live progress, and outcome of a sub-agent run attached to a parent tool call. */
const SubAgentRunRow = memo(function SubAgentRunRow({ run }: { run: AgentToolRun }) {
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

function formatElapsedDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000))
	const minutes = Math.floor(totalSeconds / 60)
	const seconds = totalSeconds % 60
	return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

/** Status, elapsed timer, cancel action, and late result/error of a background tool run (`#706`). */
export const BackgroundRunRow = memo(function BackgroundRunRow({
	run,
	onCancel,
}: {
	run: AsyncToolRunInfo
	onCancel: (handleId: string) => Promise<unknown>
}) {
	const [now, setNow] = useState(() => Date.now())
	const [cancelling, setCancelling] = useState(false)
	useEffect(() => {
		if (run.status !== 'running') return
		const timer = setInterval(() => setNow(Date.now()), 1000)
		return () => clearInterval(timer)
	}, [run.status])
	const elapsed = formatElapsedDuration((run.endedAt ?? now) - run.startedAt)
	const isError =
		run.status === 'failed' || run.status === 'timed_out' || run.status === 'cancelled'
	return (
		<Task defaultOpen={run.status === 'running' || Boolean(run.error)} className="border-t pt-2">
			<TaskTrigger title={run.toolName}>
				<div className="flex w-full cursor-pointer items-center justify-between gap-2 text-xs">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate font-medium">{run.toolName}</span>
						<Badge variant={isError ? 'destructive' : 'secondary'}>
							{run.status === 'running' && <Spinner className="mr-1 size-3" />}
							{run.status}
						</Badge>
						<span className="text-muted-foreground tabular-nums">{elapsed}</span>
					</div>
					{run.status === 'running' && (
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

/** Marks a message as waiting for its turn, with a way to withdraw it. */
