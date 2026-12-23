// A member's own memory with an agent, read and replaced through HareChat's getMemory/setMemory callables.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { Suspense, useId, useState } from 'react'
import { toast } from 'sonner'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { callQuery, HareAgentProvider, useHareAgent } from '@/lib/hare-chat'

export function AgentMemory({
	agentId,
	userId,
	enabled,
}: {
	agentId: string
	userId: string
	enabled: boolean
}) {
	const queryClient = useQueryClient()
	const loading = <Skeleton className="h-40 w-full" />
	return (
		<FieldSet>
			<FieldLegend>Your memory</FieldLegend>
			<FieldDescription>
				What this agent keeps about you across conversations. Only you see it. Edits reach the agent
				with your next message.
			</FieldDescription>
			{!enabled ? (
				<FieldDescription>Memory is off for this agent (Chat tab).</FieldDescription>
			) : (
				<SectionErrorBoundary
					title="Could not load memory"
					onReset={() =>
						void queryClient.invalidateQueries({ queryKey: ['connect-token', agentId] })
					}
				>
					<ClientOnly fallback={loading}>
						<Suspense fallback={loading}>
							<HareAgentProvider agentId={agentId} userId={userId}>
								<MemoryEditor />
							</HareAgentProvider>
						</Suspense>
					</ClientOnly>
				</SectionErrorBoundary>
			)}
		</FieldSet>
	)
}

function MemoryEditor() {
	const id = useId()
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const query = useQuery(callQuery(hare, 'getMemory'))
	const [draft, setDraft] = useState<string | null>(null)
	const save = useMutation({
		mutationFn: (text: string) => hare.agent.stub.setMemory(text),
		onSuccess: (text) => {
			queryClient.setQueryData(callQuery(hare, 'getMemory').queryKey, text)
			setDraft(null)
			toast.success('Memory saved')
		},
		onError: (error) => toast.error(error.message),
	})
	if (query.isPending) return <Skeleton className="h-40 w-full" />
	if (query.isError) {
		return (
			<Alert variant="destructive">
				<AlertTitle>Could not load memory</AlertTitle>
				<AlertDescription>
					{query.error instanceof Error ? query.error.message : 'Something went wrong.'}
				</AlertDescription>
			</Alert>
		)
	}
	const value = draft ?? query.data ?? ''
	return (
		<FieldGroup>
			<Field>
				<FieldLabel htmlFor={id} className="sr-only">
					Memory
				</FieldLabel>
				<Textarea
					id={id}
					rows={10}
					value={value}
					placeholder="Nothing yet."
					onChange={(e) => setDraft(e.target.value)}
				/>
			</Field>
			<Field orientation="horizontal">
				<Button
					type="button"
					variant="outline"
					disabled={draft === null || save.isPending}
					onClick={() => save.mutate(value)}
				>
					{save.isPending && <Spinner />}
					Save memory
				</Button>
			</Field>
		</FieldGroup>
	)
}
