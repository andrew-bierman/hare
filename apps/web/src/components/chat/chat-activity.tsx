import type { AsyncToolRunInfo } from '@hare/definition'
import { isReasoningUIPart, isToolUIPart, type UIMessage } from 'ai'
import {
	BotIcon,
	CheckIcon,
	ChevronsDownUpIcon,
	ChevronsUpDownIcon,
	CopyIcon,
	FileCode2Icon,
	WrenchIcon,
} from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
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
import { getRichToolOutputPreview, summarizeActivitySubRuns } from '@/lib/chat-run-ux'
import type { groupMessageParts } from '@/lib/chat-view'
import { codeRun, toolBadgeState } from '@/lib/chat-view'
import {
	formatToolCopyText,
	summarizeActivityEntries,
	summarizeToolInput,
	summarizeToolOutput,
	toolPartDisplayTitle,
} from '@/lib/tool-call-summary'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { type AgentToolRun, BackgroundRunRow, SubAgentRunRow } from './chat-run-rows'

export { type AgentToolRun, BackgroundRunRow, SubAgentRunRow }

export interface BulkExpandSignal {
	readonly open: boolean
	readonly version: number
}

export function Note({ children }: { children: React.ReactNode }) {
	return <p className="text-center text-muted-foreground text-xs">{children}</p>
}

function CopyToolPayloadButton({ label, text }: { label: string; text: string }) {
	const { copied, copy } = useCopyFeedback()

	const handleCopy = () => {
		void copy(text, { errorMessage: `Could not copy ${label.toLowerCase()}` })
	}

	return (
		<Button type="button" variant="ghost" size="xs" onClick={handleCopy}>
			{copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
			<span>{copied ? 'Copied' : label}</span>
		</Button>
	)
}

export const ChatToolPartCard = memo(function ChatToolPartCard({
	part,
	bulkExpand,
	onApprovalResponse,
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	part: Extract<UIMessage['parts'][number], { toolCallId: string }>
	bulkExpand?: BulkExpandSignal
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const title = toolPartDisplayTitle(part)
	const approval = part.approval
	const runs = getRunsForToolCall(part.toolCallId)
	const asyncRuns = getAsyncRunsForToolCall(part.toolCallId)
	const code = codeRun(part)
	const badge = toolBadgeState(part)
	const inputPreview = useMemo(() => summarizeToolInput(part.input), [part.input])
	const outputSummary = useMemo(
		() => summarizeToolOutput(part.output, part.errorText),
		[part.output, part.errorText],
	)
	const inputCopyText = useMemo(() => formatToolCopyText(part.input), [part.input])
	const richOutput = useMemo(
		() =>
			code?.status === 'paused' ? null : getRichToolOutputPreview(part.output, part.errorText),
		[code?.status, part.output, part.errorText],
	)
	const [showRichOutput, setShowRichOutput] = useState(false)

	return (
		<ToolCard
			needsAttention={
				part.state === 'approval-requested' ||
				runs.some((r) => r.status === 'running') ||
				asyncRuns.some((r) => r.status === 'running')
			}
			bulkExpand={bulkExpand}
		>
			{part.type === 'dynamic-tool' ? (
				<ToolHeader type={part.type} state={badge} toolName={part.toolName} title={title} />
			) : (
				<ToolHeader type={part.type} state={badge} title={title} />
			)}
			{(inputPreview || outputSummary) && (
				<div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/20 px-3 py-1.5 text-xs">
					<span className="min-w-0 truncate font-mono text-muted-foreground">
						{inputPreview ?? ''}
					</span>
					{outputSummary && (
						<Badge
							variant={outputSummary.kind === 'error' ? 'destructive' : 'outline'}
							className="shrink-0 font-normal text-[11px] tabular-nums"
						>
							{outputSummary.label}
						</Badge>
					)}
				</div>
			)}
			{code?.status === 'paused' && <PausedCodeRun executionId={code.executionId} />}
			{runs
				// Running ones are in the task tray above the composer.
				.filter((run) => run.status !== 'running')
				.map((run) => (
					<SubAgentRunRow key={run.runId} run={run} />
				))}
			<ToolContent>
				{(inputCopyText || outputSummary?.copyText || richOutput) && (
					<div className="flex flex-wrap items-center justify-end gap-1">
						{richOutput && (
							<Button
								type="button"
								variant={showRichOutput ? 'secondary' : 'ghost'}
								size="xs"
								aria-pressed={showRichOutput}
								onClick={() => setShowRichOutput((prev) => !prev)}
							>
								<FileCode2Icon className="size-3" />
								<span>
									{showRichOutput
										? 'Default view'
										: richOutput.kind === 'diff'
											? 'Inspect diff'
											: 'Rich preview'}
								</span>
							</Button>
						)}
						{inputCopyText && <CopyToolPayloadButton label="Copy input" text={inputCopyText} />}
						{outputSummary?.copyText && (
							<CopyToolPayloadButton
								label={outputSummary.kind === 'error' ? 'Copy error' : 'Copy result'}
								text={outputSummary.copyText}
							/>
						)}
					</div>
				)}
				<ToolInput input={part.input} />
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
						{showRichOutput && richOutput ? (
							<ArtifactPreview
								content={richOutput.content}
								toolName={title}
								id={part.toolCallId}
								className="max-h-96 overflow-hidden rounded-md border bg-muted/30"
							/>
						) : (
							<ToolOutput output={part.output} errorText={part.errorText} />
						)}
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
	const [bulkExpand, setBulkExpand] = useState<BulkExpandSignal | undefined>(undefined)
	const allExpanded = bulkExpand?.open ?? false

	const hasRunningToolRun = useCallback(
		(toolCallId: string) =>
			getRunsForToolCall(toolCallId).some((r) => r.status === 'running') ||
			getAsyncRunsForToolCall(toolCallId).some((r) => r.status === 'running'),
		[getAsyncRunsForToolCall, getRunsForToolCall],
	)

	const summary = useMemo(
		() =>
			summarizeActivityEntries(entries, {
				streaming,
				totalParts,
				hasRunningToolRun,
			}),
		[entries, hasRunningToolRun, streaming, totalParts],
	)
	const subRuns = useMemo(
		() => summarizeActivitySubRuns(entries, getRunsForToolCall, getAsyncRunsForToolCall),
		[entries, getAsyncRunsForToolCall, getRunsForToolCall],
	)

	return (
		<ChainOfThought defaultOpen={summary.hasRunning || summary.approvalCount > 0}>
			<ChainOfThoughtHeader>
				<span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
					<span>{summary.headerLabel}</span>
					{summary.toolPreview && (
						<span className="max-w-56 truncate font-normal text-muted-foreground text-xs">
							({summary.toolPreview})
						</span>
					)}
					{subRuns.subAgentCount > 0 && (
						<Badge variant="outline" className="gap-1 font-normal text-[11px] tabular-nums">
							<BotIcon className="size-3" />
							{subRuns.subAgentCount} {subRuns.subAgentCount === 1 ? 'sub-agent' : 'sub-agents'}
						</Badge>
					)}
					{subRuns.backgroundCount > 0 && (
						<Badge variant="outline" className="font-normal text-[11px] tabular-nums">
							{subRuns.backgroundCount} background
						</Badge>
					)}
					{summary.runningCount > 0 && (
						<Badge variant="secondary" className="gap-1 font-normal text-[11px]">
							<Spinner className="size-2.5" />
							{summary.runningCount} running
						</Badge>
					)}
					{summary.approvalCount > 0 && (
						<Badge variant="outline" className="font-normal text-[11px]">
							{summary.approvalCount} awaiting approval
						</Badge>
					)}
					{summary.errorCount > 0 && (
						<Badge variant="destructive" className="font-normal text-[11px]">
							{summary.errorCount} failed
						</Badge>
					)}
				</span>
			</ChainOfThoughtHeader>
			<ChainOfThoughtContent>
				{summary.toolCount >= 2 && (
					<div className="flex justify-end">
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() =>
								setBulkExpand((prev) => ({
									open: !allExpanded,
									version: (prev?.version ?? 0) + 1,
								}))
							}
						>
							{allExpanded ? (
								<>
									<ChevronsDownUpIcon className="size-3.5" />
									Collapse all tools
								</>
							) : (
								<>
									<ChevronsUpDownIcon className="size-3.5" />
									Expand all tools
								</>
							)}
						</Button>
					</div>
				)}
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
										bulkExpand={bulkExpand}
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

function ToolCard({
	needsAttention,
	bulkExpand,
	...props
}: ToolProps & { needsAttention: boolean; bulkExpand?: BulkExpandSignal }) {
	const [state, setState] = useState(() => ({
		open: bulkExpand ? bulkExpand.open || needsAttention : needsAttention,
		needed: needsAttention,
		bulkVersion: bulkExpand?.version ?? 0,
	}))
	const incomingVersion = bulkExpand?.version ?? 0
	if (state.needed !== needsAttention || state.bulkVersion !== incomingVersion) {
		const nextOpen =
			state.bulkVersion !== incomingVersion && bulkExpand
				? bulkExpand.open || needsAttention
				: needsAttention
					? true
					: state.open
		setState({ open: nextOpen, needed: needsAttention, bulkVersion: incomingVersion })
	}
	return (
		<Tool
			open={state.open}
			onOpenChange={(next) => setState((prev) => ({ ...prev, open: next }))}
			{...props}
		/>
	)
}
