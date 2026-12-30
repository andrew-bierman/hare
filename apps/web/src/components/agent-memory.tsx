// A member's own memory with an agent, read and replaced through HareChat's getMemory/setMemory callables.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { Suspense, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { LoadError } from '@/components/load-error'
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
import { cn } from 'cn'
import { DEFAULT_MEMORY_MAX_TOKENS, memoryBudgetState } from '@/lib/memory-budget'
import { HareAgentProvider, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

export function AgentMemory({
	agentId,
	userId,
	enabled,
	maxTokens = DEFAULT_MEMORY_MAX_TOKENS,
}: {
	agentId: string
	userId: string
	enabled: boolean
	maxTokens?: number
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
				<FieldDescription>Memory is off for this agent.</FieldDescription>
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
								<MemoryEditor maxTokens={maxTokens} />
							</HareAgentProvider>
						</Suspense>
					</ClientOnly>
				</SectionErrorBoundary>
			)}
		</FieldSet>
	)
}

function MemoryEditor({ maxTokens }: { maxTokens: number }) {
	const id = useId()
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const query = useQuery(callQuery(hare, 'getMemory'))
	const [draft, setDraft] = useState<string | null>(null)
	const { copied, copy } = useCopyFeedback()
	const save = useMutation({
		mutationFn: (text: string) => hare.agent.stub.setMemory(text),
		onSuccess: (text) => {
			queryClient.setQueryData(callQuery(hare, 'getMemory').queryKey, text)
			setDraft(null)
			toast.success('Memory saved')
		},
		onError: (error) => toast.error(error.message),
	})
	const saved = query.data ?? ''
	const value = draft ?? saved
	const dirty = draft !== null && draft !== saved
	const budget = useMemo(() => memoryBudgetState(value, maxTokens), [value, maxTokens])
	const lineCount = useMemo(() => (value.length === 0 ? 0 : value.split('\n').length), [value])
	if (query.isPending) return <Skeleton className="h-40 w-full" />
	if (query.isError) {
		return <LoadError title="Could not load memory" query={query} />
	}
	const barWidth = `${Math.min(100, budget.percent)}%`
	const statusTone =
		budget.status === 'over'
			? 'text-destructive'
			: budget.status === 'near'
				? 'text-amber-600 dark:text-amber-400'
				: 'text-muted-foreground'
	const barTone =
		budget.status === 'over'
			? 'bg-destructive'
			: budget.status === 'near'
				? 'bg-amber-500'
				: 'bg-primary'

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
					onKeyDown={(e) => {
						if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
							e.preventDefault()
							if (dirty && !save.isPending) save.mutate(value)
						}
					}}
				/>
				<div className="mt-2 flex flex-col gap-1.5">
					<div className="flex items-center justify-between text-xs">
						<span className={cn('tabular-nums', statusTone)}>
							~{budget.estimatedTokens.toLocaleString()} / {budget.maxTokens.toLocaleString()}{' '}
							tokens ({budget.percent}%)
						</span>
						<span className="text-muted-foreground tabular-nums">
							{value.length.toLocaleString()} chars · {lineCount.toLocaleString()}{' '}
							{lineCount === 1 ? 'line' : 'lines'}
							{dirty ? ' · Unsaved' : ''}
						</span>
					</div>
					<div
						className="bg-muted h-1.5 w-full overflow-hidden rounded-full"
						role="progressbar"
						aria-label="Memory token budget"
						aria-valuemin={0}
						aria-valuemax={budget.maxTokens}
						aria-valuenow={Math.min(budget.estimatedTokens, budget.maxTokens)}
					>
						<div className={cn('h-full transition-all', barTone)} style={{ width: barWidth }} />
					</div>
					{budget.status === 'over' && (
						<FieldDescription className="text-destructive">
							Over budget by ~{budget.overByTokens.toLocaleString()} tokens; trim memory so it fits
							within the agent&apos;s {budget.maxTokens.toLocaleString()}-token limit.
						</FieldDescription>
					)}
				</div>
			</Field>
			<Field orientation="horizontal" className="flex-wrap">
				<Button
					type="button"
					variant="outline"
					disabled={!dirty || save.isPending}
					title="Save memory (⌘S)"
					onClick={() => save.mutate(value)}
				>
					{save.isPending && <Spinner />}
					Save memory
				</Button>
				<Button
					type="button"
					variant="ghost"
					disabled={value.length === 0}
					onClick={() => void copy(value, { errorMessage: 'Could not copy memory to clipboard.' })}
				>
					{copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
					{copied ? 'Copied' : 'Copy'}
				</Button>
				<Button
					type="button"
					variant="ghost"
					disabled={!dirty || save.isPending}
					onClick={() => setDraft(null)}
				>
					Revert
				</Button>
				<Button
					type="button"
					variant="ghost"
					disabled={value.length === 0 || save.isPending}
					onClick={() => setDraft('')}
				>
					Clear
				</Button>
			</Field>
		</FieldGroup>
	)
}
