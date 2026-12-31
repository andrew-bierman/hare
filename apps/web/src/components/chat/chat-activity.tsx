import type { AsyncToolRunInfo } from '@hare/definition'
import { isReasoningUIPart, isToolUIPart, type UIMessage } from 'ai'
import {
	BotIcon,
	CheckIcon,
	ChevronRightIcon,
	ChevronsDownUpIcon,
	ChevronsUpDownIcon,
	CopyIcon,
	FileCode2Icon,
} from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { getRichToolOutputPreview, summarizeActivitySubRuns } from '@/lib/chat-run-ux'
import { plainActivity } from '@/lib/plain-activity'
import { settingsChangePreview } from '@/lib/settings-change-preview'
import { plainError } from '@/lib/plain-error'
import { activityLabel, stepSentence } from '@/lib/activity-label'
import type { groupMessageParts } from '@/lib/chat-view'
import { codeRun, toolBadgeState } from '@/lib/chat-view'
import {
	formatToolCopyText,
	summarizeActivityEntries,
	summarizeToolInput,
	summarizeToolOutput,
	toolName,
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
	const words = plainActivity({ name: toolName(part), title })
	const approval = part.approval
	const runs = getRunsForToolCall(part.toolCallId)
	const asyncRuns = getAsyncRunsForToolCall(part.toolCallId)
	const code = codeRun(part)
	const badge = toolBadgeState(part)
	const sentence = stepSentence(badge, words)
	const inputPreview = useMemo(() => summarizeToolInput(part.input), [part.input])
	const settingsChanges = useMemo(
		() => settingsChangePreview({ name: toolName(part), input: part.input }),
		[part],
	)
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
		<div className="flex w-full flex-col gap-2">
			<ToolCard bulkExpand={bulkExpand}>
				{part.type === 'dynamic-tool' ? (
					<ToolHeader type={part.type} state={badge} toolName={part.toolName} title={sentence} />
				) : (
					<ToolHeader type={part.type} state={badge} title={sentence} />
				)}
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
			{badge === 'output-error' && (
				<p className="text-muted-foreground text-xs">{plainError(part.errorText)}</p>
			)}
			{approval && (
				<Confirmation approval={approval} state={part.state}>
					<ConfirmationTitle>
						<ConfirmationRequest>
							<span className="font-medium text-foreground">Can I {words.ask}?</span>
							{settingsChanges ? (
								<span className="mt-2 flex max-h-72 flex-col gap-2 overflow-y-auto">
									{settingsChanges.map(({ setting, value }) => (
										<span key={setting} className="block">
											<span className="font-medium text-foreground">{setting}</span>
											<span className="block whitespace-pre-wrap wrap-anywhere">{value}</span>
										</span>
									))}
								</span>
							) : (
								inputPreview && <span className="mt-1 block wrap-anywhere">{inputPreview}</span>
							)}
						</ConfirmationRequest>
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
			{code?.status === 'paused' && <PausedCodeRun executionId={code.executionId} />}
			{runs
				// Running ones are in the task tray above the composer.
				.filter((run) => run.status !== 'running')
				.map((run) => (
					<SubAgentRunRow key={run.runId} run={run} />
				))}
			{asyncRuns.map((run) => (
				<BackgroundRunRow key={run.handleId} run={run} onCancel={onCancelAsyncTool} />
			))}
		</div>
	)
})

/**
 * The work behind a reply. A step still running is told by the activity line under the thread, so only what
 * has finished, or needs an answer, is shown here. One thing moves at a time.
 */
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

	// A step in progress stays out until it finishes or asks for something.
	const shown = entries.filter(({ part, index }) => {
		if (isToolUIPart(part)) {
			return part.state.startsWith('output-') || Boolean(part.approval) || Boolean(codeRun(part))
		}
		return !(streaming && index === totalParts - 1)
	})
	// Opens itself when something needs the member, and stays as they leave it.
	const asks = shown.some(
		({ part }) =>
			isToolUIPart(part) &&
			(part.state === 'approval-requested' || codeRun(part)?.status === 'paused'),
	)
	const [group, setGroup] = useState({ open: asks, asks })
	if (asks !== group.asks) setGroup({ open: asks || group.open, asks })

	if (shown.length === 0) return null

	const card = (part: Parameters<typeof ChatToolPartCard>[0]['part']) => (
		<ChatToolPartCard
			part={part}
			onApprovalResponse={onApprovalResponse}
			getRunsForToolCall={getRunsForToolCall}
			getAsyncRunsForToolCall={getAsyncRunsForToolCall}
			onCancelAsyncTool={onCancelAsyncTool}
		/>
	)

	// One step needs no group around it: its card already says what happened.
	const only = entries.length === 1 ? entries[0]?.part : undefined
	if (only && isToolUIPart(only)) return card(only)

	return (
		<Collapsible
			open={group.open}
			onOpenChange={(open) => setGroup((prev) => ({ ...prev, open }))}
			className="text-muted-foreground text-sm"
		>
			<CollapsibleTrigger className="group flex max-w-full flex-wrap items-center gap-1.5 rounded-md text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
				<span className="min-w-0 wrap-anywhere">{activityLabel(entries, summary)}</span>
				{subRuns.subAgentCount > 0 && (
					<Badge variant="outline" className="gap-1 font-normal text-[11px] tabular-nums">
						<BotIcon className="size-3" />
						{subRuns.subAgentCount} {subRuns.subAgentCount === 1 ? 'helper' : 'helpers'}
					</Badge>
				)}
				{subRuns.backgroundCount > 0 && (
					<Badge variant="outline" className="font-normal text-[11px] tabular-nums">
						{subRuns.backgroundCount} in the background
					</Badge>
				)}
				<ChevronRightIcon className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
			</CollapsibleTrigger>
			<CollapsibleContent className="mt-2 flex flex-col gap-2 pl-3">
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
									Hide all details
								</>
							) : (
								<>
									<ChevronsUpDownIcon className="size-3.5" />
									Show all details
								</>
							)}
						</Button>
					</div>
				)}
				{shown.map(({ part, index }) => {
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
							<ChatToolPartCard
								key={key}
								part={part}
								bulkExpand={bulkExpand}
								onApprovalResponse={onApprovalResponse}
								getRunsForToolCall={getRunsForToolCall}
								getAsyncRunsForToolCall={getAsyncRunsForToolCall}
								onCancelAsyncTool={onCancelAsyncTool}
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
						return <p key={key}>{text}</p>
					}
					return null
				})}
			</CollapsibleContent>
		</Collapsible>
	)
})

/** Closed until asked: the header says what happened, the technical details are inside. */
function ToolCard({ bulkExpand, ...props }: ToolProps & { bulkExpand?: BulkExpandSignal }) {
	const [state, setState] = useState(() => ({
		open: bulkExpand?.open ?? false,
		bulkVersion: bulkExpand?.version ?? 0,
	}))
	if (bulkExpand && state.bulkVersion !== bulkExpand.version) {
		setState({ open: bulkExpand.open, bulkVersion: bulkExpand.version })
	}
	return (
		<Tool
			className="mb-0"
			open={state.open}
			onOpenChange={(next) => setState((prev) => ({ ...prev, open: next }))}
			{...props}
		/>
	)
}
