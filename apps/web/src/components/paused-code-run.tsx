// A code run waiting for approval (`tools.codeExecution`). Codemode reports the pause as the tool's output, not
// as an AI SDK approval request, so the chat draws it here. The arguments come from the agent rather than the
// thread, which keeps only a shortened copy: a person approves what will actually run.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
		<Alert className="m-3 w-auto">
			<AlertTitle>
				{action
					? `Allow this code to run ${toolTitle(action.method)}?`
					: loading
						? 'Loading what this code wants to do…'
						: error
							? 'Could not load what this code wants to do'
							: 'This run is no longer waiting for approval'}
			</AlertTitle>
			<AlertDescription className="min-w-0">
				{error && (
					<>
						<p>{error}</p>
						<Button size="sm" variant="outline" disabled={deciding} onClick={onRetry}>
							Try again
						</Button>
					</>
				)}
				{action && (
					<>
						<pre className="max-h-60 w-full overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 text-xs">
							{JSON.stringify(action.args ?? {}, null, 2)}
						</pre>
						<div className="flex items-center gap-2 self-end">
							{deciding && <Spinner />}
							<Button size="sm" variant="outline" disabled={deciding} onClick={onDeny}>
								Deny
							</Button>
							<Button size="sm" disabled={deciding} onClick={onApprove}>
								Approve
							</Button>
						</div>
					</>
				)}
			</AlertDescription>
		</Alert>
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
