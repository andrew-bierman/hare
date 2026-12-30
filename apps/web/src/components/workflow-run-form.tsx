// Form to launch a workflow run with idempotency, ⌘↵ submit, and input character budget readout.
import { WORKFLOW_LIMITS, type WorkflowRunView } from '@hare/definition'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PlayIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
	type AgentRef,
	messageOf,
	startWorkflowRun,
	workflowRunQuery,
	workflowRunsQuery,
} from '@/lib/workflow-runs'

/** Shows a run the server just returned at once, and refreshes the list beside it. */
export function useRunUpdate(agent: AgentRef) {
	const queryClient = useQueryClient()
	return async (run: WorkflowRunView) => {
		const { queryKey } = workflowRunQuery({ ...agent, runId: run.runId })
		// A poll sent before this answer would otherwise put the old state back when it lands.
		await queryClient.cancelQueries({ queryKey })
		queryClient.setQueryData(queryKey, run)
		return queryClient.invalidateQueries({ queryKey: workflowRunsQuery(agent).queryKey })
	}
}

export function RunForm({
	agent,
	workflows,
	onStarted,
}: {
	agent: AgentRef
	workflows: ReadonlyArray<{ name: string; description: string }>
	onStarted: (runId: string) => void
}) {
	const id = useId()
	const [chosen, setChosen] = useState(workflows[0]?.name ?? '')
	const workflow = workflows.find((w) => w.name === chosen) ?? workflows[0]
	const [input, setInput] = useState('')
	// One key per filled-in form: a double press, or a retry after a lost answer, starts one run.
	const key = useRef<string | null>(null)
	const queryClient = useQueryClient()
	const update = useRunUpdate(agent)
	const start = useMutation({
		mutationFn: () => {
			key.current ??= crypto.randomUUID()
			return startWorkflowRun({
				...agent,
				workflow: workflow?.name ?? '',
				input,
				idempotencyKey: key.current,
			})
		},
		onSuccess: async (run) => {
			key.current = null
			setInput('')
			onStarted(run.runId)
			await update(run)
			await queryClient.invalidateQueries({ queryKey: workflowRunsQuery(agent).queryKey })
		},
	})
	const changed = () => {
		key.current = null
		start.reset()
	}
	const nearCharLimit = input.length >= Math.floor(WORKFLOW_LIMITS.inputChars * 0.85)
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault()
				if (!start.isPending && workflow) start.mutate()
			}}
		>
			<FieldGroup>
				<Field>
					<FieldLabel htmlFor={`${id}-workflow`}>Workflow</FieldLabel>
					<Select
						value={workflow?.name}
						disabled={start.isPending}
						onValueChange={(name) => {
							setChosen(name)
							changed()
						}}
					>
						<SelectTrigger id={`${id}-workflow`} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{workflows.map(({ name }) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{workflow?.description && (
						<p className="break-words text-muted-foreground text-sm">{workflow.description}</p>
					)}
				</Field>
				<Field data-invalid={start.isError}>
					<div className="flex items-center justify-between gap-2">
						<FieldLabel htmlFor={`${id}-input`}>Input</FieldLabel>
						{input.length > 0 && (
							<span
								className={cn(
									'font-mono text-[11px] tabular-nums',
									nearCharLimit ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground',
								)}
							>
								{input.length.toLocaleString()} / {WORKFLOW_LIMITS.inputChars.toLocaleString()}
							</span>
						)}
					</div>
					<Textarea
						id={`${id}-input`}
						value={input}
						readOnly={start.isPending}
						rows={3}
						maxLength={WORKFLOW_LIMITS.inputChars}
						placeholder="What the run should work on"
						aria-describedby={start.isError ? `${id}-error` : undefined}
						onKeyDown={(e) => {
							if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !start.isPending && workflow) {
								e.preventDefault()
								start.mutate()
							}
						}}
						onChange={(e) => {
							setInput(e.target.value)
							changed()
						}}
					/>
					{start.isError && (
						<FieldError id={`${id}-error`} errors={[{ message: messageOf(start.error) }]} />
					)}
				</Field>
				<div className="flex items-center gap-2.5">
					<Button type="submit" className="self-start" disabled={start.isPending || !workflow}>
						{start.isPending ? <Spinner /> : <PlayIcon />}
						Run
					</Button>
					<span className="text-muted-foreground text-xs">⌘↵ to run</span>
				</div>
			</FieldGroup>
		</form>
	)
}
