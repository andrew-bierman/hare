// A code run waiting for approval (`tools.codeExecution`). Codemode reports the pause as the tool's output, not
// as an AI SDK approval request, so the chat draws it here. The arguments come from the agent rather than the
// thread, which keeps only a shortened copy: a person approves what will actually run.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CodeBlock } from '@/components/ai-elements/code-block'
import {
	Confirmation,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationTitle,
} from '@/components/ai-elements/confirmation'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { decisionError, toolTitle } from '@/lib/chat-view'
import { type PendingCodeAction, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'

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
	return (
		// Codemode has no AI SDK approval part; the run id stands in so the stock Confirmation can draw it.
		<Confirmation
			approval={{ id: 'paused-code' }}
			state="approval-requested"
			className="m-3 w-auto"
		>
			<ConfirmationTitle>
				{action
					? `Allow this code to run ${toolTitle(action.method)}?`
					: loading
						? 'Loading what this code wants to do…'
						: error
							? 'Could not load what this code wants to do'
							: 'This run is no longer waiting for approval'}
			</ConfirmationTitle>
			{error && (
				<div className="flex flex-col items-start gap-2 text-muted-foreground text-sm">
					<p>{error}</p>
					<Button size="sm" variant="outline" disabled={deciding} onClick={onRetry}>
						Try again
					</Button>
				</div>
			)}
			{action && (
				<>
					<div className="max-h-60 min-w-0 overflow-auto">
						{/* Wrapped: a person approves this, so nothing may hide off to the side. */}
						<CodeBlock
							className="[&_pre]:whitespace-pre-wrap [&_pre]:break-words [&_pre]:p-3 [&_pre]:text-xs"
							code={JSON.stringify(action.args ?? {}, null, 2)}
							language="json"
						/>
					</div>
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
