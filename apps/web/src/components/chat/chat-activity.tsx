import type { AsyncToolRunInfo } from '@hare/definition'
import { isReasoningUIPart, isToolUIPart, type UIMessage } from 'ai'
import { CheckIcon, ChevronRightIcon, CopyIcon, FileCode2Icon } from 'lucide-react'
import { Fragment, memo, useMemo, useState } from 'react'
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
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from '@/components/ai-elements/tool'
import { PausedCodeRun } from '@/components/paused-code-run'
import { VaultedToolOutputControl } from '@/components/tool-output-viewer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { getRichToolOutputPreview } from '@/lib/chat-run-ux'
import { doneLine, plainActivity } from '@/lib/plain-activity'
import { plainError } from '@/lib/plain-error'
import type { groupMessageParts } from '@/lib/chat-view'
import { codeRun, toolBadgeState } from '@/lib/chat-view'
import {
	formatToolCopyText,
	summarizeToolInput,
	summarizeToolOutput,
	toolName,
	toolPartDisplayTitle,
} from '@/lib/tool-call-summary'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { type AgentToolRun, BackgroundRunRow, SubAgentRunRow } from './chat-run-rows'

export { type AgentToolRun, BackgroundRunRow, SubAgentRunRow }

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
	getRunsForToolCall,
	getAsyncRunsForToolCall,
	onCancelAsyncTool,
}: {
	part: Extract<UIMessage['parts'][number], { toolCallId: string }>
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}) {
	const title = toolPartDisplayTitle(part)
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

	const inputPreviewShown = inputPreview || outputSummary
	return (
		<Tool defaultOpen className="mb-0">
			{part.type === 'dynamic-tool' ? (
				<ToolHeader type={part.type} state={badge} toolName={part.toolName} title={title} />
			) : (
				<ToolHeader type={part.type} state={badge} title={title} />
			)}
			{inputPreviewShown && (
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
		</Tool>
	)
})

type ActivityEntry = Extract<
	ReturnType<typeof groupMessageParts>[number],
	{ kind: 'activity' }
>['entries'][number]

type ToolPart = Extract<UIMessage['parts'][number], { toolCallId: string }>

interface ToolRunHandlers {
	onApprovalResponse: (response: { id: string; approved: boolean }) => void
	getRunsForToolCall: (toolCallId: string) => AgentToolRun[]
	getAsyncRunsForToolCall: (toolCallId: string) => AsyncToolRunInfo[]
	onCancelAsyncTool: (handleId: string) => Promise<unknown>
}

function words(part: ToolPart) {
	return plainActivity({ name: toolName(part), title: toolPartDisplayTitle(part) })
}

function stepLabel(part: ToolPart) {
	const { ask, doing, done } = words(part)
	if (part.state === 'output-error') return `Could not ${ask}`
	if (part.state === 'output-denied') return `Did not ${ask}`
	return part.state === 'output-available' ? done : doing
}

/** One step in plain words; its technical name, input and output open on request. */
function ActivityStep({ part, ...handlers }: ToolRunHandlers & { part: ToolPart }) {
	const [open, setOpen] = useState(false)
	const failed = part.state === 'output-error'
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<CollapsibleTrigger className="group flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md py-1 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
				<span className={failed ? 'text-destructive' : undefined}>{stepLabel(part)}</span>
				<span className="text-xs underline-offset-4 group-hover:underline">
					{open ? 'Hide details' : 'Details'}
				</span>
			</CollapsibleTrigger>
			{failed && (
				<p className="pb-1 text-muted-foreground text-xs">{plainError(part.errorText)}</p>
			)}
			<CollapsibleContent>
				<ChatToolPartCard part={part} {...handlers} />
			</CollapsibleContent>
		</Collapsible>
	)
}

/** A call waiting for the member's OK: always in view, asked in plain words. */
function ApprovalRequest({
	part,
	onApprovalResponse,
}: {
	part: ToolPart
	onApprovalResponse: ToolRunHandlers['onApprovalResponse']
}) {
	const approval = part.approval
	const preview = useMemo(() => summarizeToolInput(part.input), [part.input])
	if (!approval) return null
	return (
		<Confirmation approval={approval} state={part.state}>
			<ConfirmationTitle>
				<ConfirmationRequest>
					<span className="font-medium text-foreground">Can I {words(part).ask}?</span>
					{preview && <span className="mt-1 block break-words">{preview}</span>}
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
	)
}

/**
 * The work behind a reply, as one line. The step running now is told by the persona under the thread, so the
 * line holds only what has finished and appears once there is something to say.
 */
export const ChatActivityBlock = memo(function ChatActivityBlock({
	messageId,
	totalParts,
	entries,
	streaming,
	...handlers
}: ToolRunHandlers & {
	messageId: string
	totalParts: number
	entries: ActivityEntry[]
	streaming: boolean
}) {
	const tools = entries.flatMap(({ part }) => (isToolUIPart(part) ? [part] : []))
	// A step still running, or waiting for an answer, is told elsewhere.
	const finished = entries.filter(({ part, index }) => {
		if (isToolUIPart(part)) return part.state.startsWith('output-')
		return isReasoningUIPart(part) && (!streaming || index < totalParts - 1)
	})
	const failures = tools.filter((part) => part.state === 'output-error').length
	const background = tools.some((part) =>
		handlers.getAsyncRunsForToolCall(part.toolCallId).some((run) => run.status === 'running'),
	)
	const done = tools
		.filter((part) => part.state === 'output-available')
		.map((part) => words(part).done)
	const denied = tools.filter((part) => part.state === 'output-denied').map(stepLabel)
	// With tools, say only what really ran: a refused or failed step is never summed up as done.
	const ran = done.length > 0 || tools.length === 0 ? doneLine(done) : null
	const summary = [
		background ? 'Working in the background' : ran,
		...denied,
		failures > 0 ? `${failures} ${failures === 1 ? 'step' : 'steps'} did not work` : null,
	]
		.filter(Boolean)
		.join(' · ')

	// Nothing to say yet: an empty box would still take the thread's gap.
	const asks = tools.some((part) => part.approval || codeRun(part)?.status === 'paused')
	if (finished.length === 0 && !asks) return null

	return (
		<div className="flex w-full flex-col gap-2">
			{finished.length > 0 && (
				<Collapsible className="text-muted-foreground text-sm">
					<CollapsibleTrigger className="group flex max-w-full items-center gap-1 rounded-md text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
						<span className="truncate">{summary}</span>
						<ChevronRightIcon className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
					</CollapsibleTrigger>
					<CollapsibleContent className="mt-1 flex flex-col gap-1 pl-3">
						{entries.map(({ part, index }) => {
							const key = `${messageId}-${index}`
							if (isReasoningUIPart(part)) {
								return (
									<Reasoning
										key={key}
										defaultOpen={false}
										isStreaming={streaming && index === totalParts - 1}
										className="mb-0"
									>
										<ReasoningTrigger />
										<ReasoningContent>{part.text}</ReasoningContent>
									</Reasoning>
								)
							}
							if (isToolUIPart(part)) {
								return <ActivityStep key={key} part={part} {...handlers} />
							}
							return null
						})}
					</CollapsibleContent>
				</Collapsible>
			)}
			{tools.map((part) => {
				const code = codeRun(part)
				return (
					<Fragment key={part.toolCallId}>
						<ApprovalRequest part={part} onApprovalResponse={handlers.onApprovalResponse} />
						{code?.status === 'paused' && <PausedCodeRun executionId={code.executionId} />}
					</Fragment>
				)
			})}
		</div>
	)
})
