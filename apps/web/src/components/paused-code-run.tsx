// A code run waiting for approval (`tools.codeExecution`). Codemode reports the pause as the tool's output, not
// as an AI SDK approval request, so the chat draws it here. The arguments come from the agent rather than the
// thread, which keeps only a shortened copy: a person approves what will actually run.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, CopyIcon, HashIcon, ShieldAlertIcon, WrapTextIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
	Confirmation,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationTitle,
} from '@/components/ai-elements/confirmation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { type JsonTokenKind, tokenizeJsonLine } from '@/lib/artifact-preview'
import { summarizePausedCodeAction } from '@/lib/chat-run-ux'
import { decisionError, toolTitle } from '@/lib/chat-view'
import { type PendingCodeAction, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { useCopyFeedback } from '@/lib/use-copy-feedback'
import { cn } from '@/lib/utils'

const JSON_TOKEN_CLASSES: Record<JsonTokenKind, string> = {
	key: 'text-sky-700 dark:text-sky-300',
	string: 'text-emerald-700 dark:text-emerald-300',
	number: 'text-amber-800 dark:text-amber-300',
	boolean: 'text-purple-700 dark:text-purple-300',
	null: 'text-purple-700 italic dark:text-purple-300',
	punctuation: 'text-muted-foreground',
	plain: '',
}

function PausedCodeArgsPre({
	jsonText,
	showLineNumbers,
	wrapLines,
}: {
	jsonText: string
	showLineNumbers: boolean
	wrapLines: boolean
}) {
	const lines = useMemo(() => jsonText.split('\n'), [jsonText])
	return (
		<pre
			data-artifact-mode="json"
			className="max-h-64 w-full min-w-0 max-w-full overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-relaxed"
		>
			{lines.map((line, index) => {
				const tokens = tokenizeJsonLine(line)
				let offset = 0
				return (
					<span
						key={`arg-line-${index + 1}`}
						className="flex items-stretch hover:bg-foreground/[0.03]"
					>
						{showLineNumbers && (
							<span
								aria-hidden="true"
								className="mr-3 w-7 shrink-0 select-none border-r border-border/50 pr-2 text-right text-[11px] text-muted-foreground/70 tabular-nums"
							>
								{index + 1}
							</span>
						)}
						<span
							className={cn(
								'min-w-0 flex-1',
								wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
							)}
						>
							{tokens.length === 0
								? ' '
								: tokens.map((tok) => {
										const key = `${index + 1}-${offset}-${tok.kind}`
										offset += tok.text.length
										return (
											<span key={key} className={JSON_TOKEN_CLASSES[tok.kind]}>
												{tok.text}
											</span>
										)
									})}
						</span>
					</span>
				)
			})}
		</pre>
	)
}

export function PausedCodeRunView({
	action,
	loading,
	error,
	deciding,
	onApprove,
	onDeny,
	onRetry,
}: {
	/** The action the run is waiting on; undefined until loaded, or once it was decided elsewhere. */
	action?: PendingCodeAction
	loading: boolean
	error?: string
	deciding: boolean
	onApprove: () => void
	onDeny: () => void
	onRetry: () => void
}) {
	const { copied, copy } = useCopyFeedback()
	const [showLineNumbers, setShowLineNumbers] = useState(true)
	const [wrapLines, setWrapLines] = useState(true)
	const payload = useMemo(() => (action ? summarizePausedCodeAction(action) : null), [action])

	return (
		// Codemode has no AI SDK approval part; the run id stands in so the stock Confirmation can draw it.
		<Confirmation
			approval={{ id: 'paused-code' }}
			state="approval-requested"
			className="m-3 w-auto"
		>
			<ConfirmationTitle>
				<div className="flex flex-wrap items-center gap-2">
					<ShieldAlertIcon className="size-4 shrink-0" />
					<span>
						{action
							? `Allow this code to run ${toolTitle(action.method)}?`
							: loading
								? 'Loading what this code wants to do…'
								: error
									? 'Could not load what this code wants to do'
									: 'This run is no longer waiting for approval'}
					</span>
					{action && (
						<>
							{action.connector && (
								<Badge variant="outline" className="font-mono text-[10px]">
									{action.connector}
								</Badge>
							)}
							{action.seq > 0 && (
								<Badge variant="secondary" className="text-[10px] tabular-nums">
									Step #{action.seq + 1}
								</Badge>
							)}
						</>
					)}
				</div>
			</ConfirmationTitle>
			{error && (
				<div className="flex flex-col items-start gap-2 text-muted-foreground text-sm">
					<p>{error}</p>
					<Button size="sm" variant="outline" disabled={deciding} onClick={onRetry}>
						Try again
					</Button>
				</div>
			)}
			{action && payload && (
				<>
					<div className="flex w-full flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
						<div className="flex flex-wrap items-center gap-1.5">
							<Badge variant="outline" className="text-[10px]">
								JSON
							</Badge>
							<span className="tabular-nums">
								{payload.argSummary} · {payload.byteLabel}
							</span>
						</div>
						<div className="flex flex-wrap items-center gap-1">
							<Button
								type="button"
								size="xs"
								variant={showLineNumbers ? 'secondary' : 'ghost'}
								className="h-6 px-2 text-[11px]"
								aria-pressed={showLineNumbers}
								onClick={() => setShowLineNumbers((prev) => !prev)}
							>
								<HashIcon className="size-3" />
								<span>Lines</span>
							</Button>
							<Button
								type="button"
								size="xs"
								variant={wrapLines ? 'secondary' : 'ghost'}
								className="h-6 px-2 text-[11px]"
								aria-pressed={wrapLines}
								onClick={() => setWrapLines((prev) => !prev)}
							>
								<WrapTextIcon className="size-3" />
								<span>Wrap</span>
							</Button>
							<Button
								type="button"
								size="xs"
								variant="ghost"
								className="h-6 px-2 text-[11px]"
								onClick={() => void copy(payload.jsonText)}
							>
								{copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
								<span>{copied ? 'Copied' : 'Copy args'}</span>
							</Button>
						</div>
					</div>
					{/* Wrapped by default in a semantic <pre>: a person approves this, so nothing hides off to the side. */}
					<PausedCodeArgsPre
						jsonText={payload.jsonText}
						showLineNumbers={showLineNumbers}
						wrapLines={wrapLines}
					/>
					<ConfirmationActions>
						{deciding && <Spinner />}
						<ConfirmationAction variant="outline" disabled={deciding} onClick={onDeny}>
							Deny
						</ConfirmationAction>
						<ConfirmationAction disabled={deciding} onClick={onApprove}>
							Approve
						</ConfirmationAction>
					</ConfirmationActions>
				</>
			)}
		</Confirmation>
	)
}

export function PausedCodeRun({ executionId }: { executionId: string }) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const query = callQuery(hare, 'pendingExecutions', executionId)
	const pending = useQuery({ ...query, staleTime: 0 })
	const action = pending.data?.[0]
	const decide = useMutation({
		mutationFn: async ({ approved, seq }: { approved: boolean; seq?: number }) => {
			const outcome = approved
				? await hare.agent.stub.approveExecution(executionId, seq)
				: await hare.agent.stub.rejectExecution(executionId)
			// A refused decision resolves with an error status instead of throwing.
			const problem = decisionError(outcome)
			if (problem) throw new Error(problem)
		},
		onError: (error) => toast.error(error.message),
		// A resumed run can pause again under the same id, on its next action.
		onSettled: () => queryClient.invalidateQueries({ queryKey: query.queryKey }),
	})
	return (
		<PausedCodeRunView
			action={action}
			loading={pending.isPending}
			error={pending.error?.message}
			deciding={decide.isPending || pending.isFetching}
			onApprove={() => decide.mutate({ approved: true, seq: action?.seq })}
			onDeny={() => decide.mutate({ approved: false })}
			onRetry={() => void pending.refetch()}
		/>
	)
}
