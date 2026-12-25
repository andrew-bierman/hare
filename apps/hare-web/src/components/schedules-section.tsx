// Scheduled tasks for an agent: recurring prompts that fire as gated, metered turns.
// Stored per agent instance (Durable Object) via the Agents SDK Scheduler; the owner edits them here.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { Suspense, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { NextRunTime } from '@/components/local-time'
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
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { callQuery, HareAgentProvider, type ScheduledTaskRow, useHareAgent } from '@/lib/hare-chat'

/** The picker's value for no workflow; workflow names cannot contain underscores. */
const CHAT_REPLY = '__chat__'

/** The `workflow` part of a create or update call: nothing unless the choice differs from the saved task. */
export function workflowChange(options: { chosen: string | null; saved?: string | null }) {
	const { chosen, saved = null } = options
	return chosen === saved ? {} : { workflow: chosen }
}

export function SchedulesSection({
	agentId,
	userId,
	enabled,
	canEdit,
	maxPerAgent,
	minIntervalMinutes,
	defaultTimezone,
	workflows,
}: {
	agentId: string
	userId: string
	enabled: boolean
	canEdit: boolean
	/** Effective cap from the definition; shown so the limit is never a surprise. */
	maxPerAgent: number
	minIntervalMinutes: number
	defaultTimezone: string
	/** Names of the saved definition's workflows, which a task may start instead of a chat turn. */
	workflows: string[]
}) {
	const queryClient = useQueryClient()
	const loading = <Skeleton className="h-40 w-full" />
	return (
		<FieldSet>
			<FieldLegend>Scheduled tasks</FieldLegend>
			<FieldDescription>
				Recurring prompts that run as metered turns in the agent&apos;s timezone. Only the
				organization owner can add, edit, or remove them.
			</FieldDescription>
			{!enabled ? (
				<FieldDescription>
					Scheduled tasks are turned off for this agent. Turn them on and save to manage tasks.
				</FieldDescription>
			) : (
				<SectionErrorBoundary
					title="Could not load scheduled tasks"
					onReset={() =>
						void queryClient.invalidateQueries({ queryKey: ['connect-token', agentId] })
					}
				>
					<ClientOnly fallback={loading}>
						<Suspense fallback={loading}>
							<HareAgentProvider agentId={agentId} userId={userId}>
								<SchedulesEditor
									canEdit={canEdit}
									maxPerAgent={maxPerAgent}
									minIntervalMinutes={minIntervalMinutes}
									defaultTimezone={defaultTimezone}
									workflows={workflows}
								/>
							</HareAgentProvider>
						</Suspense>
					</ClientOnly>
				</SectionErrorBoundary>
			)}
		</FieldSet>
	)
}

export function ScheduleRunFields({
	workflows,
	workflow,
	onWorkflowChange,
	prompt,
	onPromptChange,
}: {
	workflows: string[]
	workflow: string | null
	onWorkflowChange: (workflow: string | null) => void
	prompt: string
	onPromptChange: (prompt: string) => void
}) {
	// A task can outlive its workflow; its name stays listed so editing the task shows what is saved.
	const choices =
		workflow !== null && !workflows.includes(workflow) ? [...workflows, workflow] : workflows
	return (
		<>
			{choices.length > 0 && (
				<Field>
					<FieldLabel htmlFor="schedule-workflow">Runs</FieldLabel>
					<Select
						value={workflow ?? CHAT_REPLY}
						onValueChange={(value) => onWorkflowChange(value === CHAT_REPLY ? null : value)}
					>
						<SelectTrigger id="schedule-workflow" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={CHAT_REPLY}>Chat reply</SelectItem>
							{choices.map((name) => (
								<SelectItem key={name} value={name}>
									{name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
			)}
			<Field>
				<FieldLabel htmlFor="schedule-prompt">
					{workflow === null ? 'Prompt' : 'Workflow input'}
				</FieldLabel>
				<Textarea
					id="schedule-prompt"
					value={prompt}
					onChange={(e) => onPromptChange(e.target.value)}
					placeholder={
						workflow === null
							? 'What should the agent do when this fires?'
							: 'What should the workflow start with?'
					}
				/>
			</Field>
		</>
	)
}

export function SchedulesEditor({
	canEdit,
	maxPerAgent,
	minIntervalMinutes,
	defaultTimezone,
	workflows,
}: {
	canEdit: boolean
	maxPerAgent: number
	minIntervalMinutes: number
	defaultTimezone: string
	workflows: string[]
}) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const query = useQuery(callQuery(hare, 'listScheduledTasks'))
	const schedules: ScheduledTaskRow[] = query.data ?? []
	const [name, setName] = useState('')
	const [prompt, setPrompt] = useState('')
	const [workflow, setWorkflow] = useState<string | null>(null)
	const [scheduleExpr, setScheduleExpr] = useState('')
	const [timezone, setTimezone] = useState(defaultTimezone)
	const [editingId, setEditingId] = useState<string | null>(null)

	const resetForm = () => {
		setEditingId(null)
		setName('')
		setPrompt('')
		setWorkflow(null)
		setScheduleExpr('')
		setTimezone(defaultTimezone)
	}

	const startEdit = (item: ScheduledTaskRow) => {
		setEditingId(item.id)
		setName(item.name)
		setPrompt(item.prompt)
		setWorkflow(item.workflow ?? null)
		setScheduleExpr(item.schedule)
		setTimezone(item.timezone ?? defaultTimezone)
	}

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: ['hare-chat', hare.agentId, 'listScheduledTasks'] })

	const create = useMutation({
		mutationFn: () =>
			hare.agent.stub.createScheduledTask({
				name,
				prompt,
				schedule: scheduleExpr,
				timezone: timezone.trim() || undefined,
				...workflowChange({ chosen: workflow }),
			}),
		onSuccess: () => {
			resetForm()
			toast.success('Schedule created')
			void refresh()
		},
		onError: (error) =>
			toast.error(error instanceof Error ? error.message : 'Could not create schedule'),
	})

	const update = useMutation({
		mutationFn: (input: {
			id: string
			name?: string
			prompt?: string
			schedule?: string
			timezone?: string
			enabled?: boolean
			workflow?: string | null
		}) => hare.agent.stub.updateScheduledTask({ ...input }),
		onSuccess: (_data, variables) => {
			// Pause and Resume send only `enabled`; they must not discard an edit in progress.
			if (variables.id === editingId && variables.enabled === undefined) resetForm()
			toast.success('Schedule updated')
			void refresh()
		},
		onError: (error) =>
			toast.error(error instanceof Error ? error.message : 'Could not update schedule'),
	})

	const remove = useMutation({
		mutationFn: (id: string) => hare.agent.stub.deleteScheduledTask({ id }),
		onSuccess: (_data, id) => {
			if (id === editingId) resetForm()
			toast.success('Schedule deleted')
			void refresh()
		},
		onError: (error) =>
			toast.error(error instanceof Error ? error.message : 'Could not delete schedule'),
	})

	const saving = create.isPending || update.isPending
	const canSubmit = Boolean(!saving && name.trim() && prompt.trim() && scheduleExpr.trim())
	const submitForm = () => {
		if (editingId) {
			update.mutate({
				id: editingId,
				name,
				prompt,
				schedule: scheduleExpr,
				timezone: timezone.trim() || undefined,
				...workflowChange({
					chosen: workflow,
					saved: schedules.find((item) => item.id === editingId)?.workflow,
				}),
			})
		} else {
			create.mutate()
		}
	}

	return (
		<div className="space-y-4">
			{query.isPending ? (
				<Skeleton className="h-16 w-full" />
			) : query.isError ? (
				<Alert variant="destructive">
					<AlertTitle>Could not load scheduled tasks</AlertTitle>
					<AlertDescription>
						{query.error instanceof Error ? query.error.message : 'Something went wrong.'}
					</AlertDescription>
				</Alert>
			) : schedules.length === 0 ? (
				<FieldDescription>No scheduled tasks yet.</FieldDescription>
			) : (
				<ul className="space-y-3">
					{schedules.map((schedule) => (
						<li key={schedule.id} className="rounded-lg border p-3">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="min-w-0 break-words font-medium">{schedule.name}</span>
								<span className="text-sm text-muted-foreground">
									{schedule.enabled ? 'On' : 'Off'} · next:{' '}
									<NextRunTime value={schedule.nextRunAt} />
								</span>
							</div>
							<p className="mt-1 break-words text-sm text-muted-foreground">
								{schedule.schedule}
								{schedule.timezone ? ` · ${schedule.timezone}` : ''}
								{schedule.workflow ? ` · workflow: ${schedule.workflow}` : ''}
							</p>
							{schedule.lastError && (
								<p className="mt-1 break-words text-sm text-destructive">
									Last run failed: {schedule.lastError}
								</p>
							)}
							{canEdit && (
								<div className="mt-2 flex flex-wrap gap-2">
									<Button
										type="button"
										size="sm"
										variant="outline"
										onClick={() => startEdit(schedule)}
									>
										Edit
									</Button>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={update.isPending}
										onClick={() => update.mutate({ id: schedule.id, enabled: !schedule.enabled })}
									>
										{schedule.enabled ? 'Pause' : 'Resume'}
									</Button>
									<ConfirmButton
										label="Delete"
										size="sm"
										title={`Delete ${schedule.name}?`}
										description="It will not run again. This cannot be undone."
										disabled={remove.isPending}
										onConfirm={() => remove.mutate(schedule.id)}
									/>
								</div>
							)}
						</li>
					))}
				</ul>
			)}
			{canEdit && (
				<FieldGroup
					onKeyDown={(e) => {
						// Inside the agent settings form, Enter in an input would save the agent instead.
						if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return
						e.preventDefault()
						if (canSubmit) submitForm()
					}}
				>
					<Field>
						<FieldLabel htmlFor="schedule-name">Name</FieldLabel>
						<Input
							id="schedule-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="Morning brief"
						/>
					</Field>
					<ScheduleRunFields
						workflows={workflows}
						workflow={workflow}
						onWorkflowChange={setWorkflow}
						prompt={prompt}
						onPromptChange={setPrompt}
					/>
					<Field>
						<FieldLabel htmlFor="schedule-expression">Schedule</FieldLabel>
						<Input
							id="schedule-expression"
							value={scheduleExpr}
							onChange={(e) => setScheduleExpr(e.target.value)}
							placeholder="every day at 09:00"
							autoCapitalize="none"
							autoCorrect="off"
							spellCheck={false}
						/>
						<FieldDescription>
							Supports &quot;every 15 minutes&quot;, &quot;every 2 hours&quot;, &quot;every day at
							09:00&quot;, &quot;every weekday at 09:00&quot;, or &quot;every week on mon,thu at
							18:30&quot;. Minimum interval: {minIntervalMinutes} minutes. At most {maxPerAgent}{' '}
							schedules per agent.
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="schedule-timezone">Timezone</FieldLabel>
						<Input
							id="schedule-timezone"
							value={timezone}
							onChange={(e) => setTimezone(e.target.value)}
							placeholder={defaultTimezone}
							autoCapitalize="none"
							autoCorrect="off"
							spellCheck={false}
						/>
					</Field>
					<div className="flex flex-wrap gap-2">
						<Button type="button" disabled={!canSubmit} onClick={submitForm}>
							{saving && <Spinner />}
							{editingId ? 'Save schedule' : 'Add schedule'}
						</Button>
						{editingId && (
							<Button type="button" variant="outline" disabled={saving} onClick={resetForm}>
								Cancel
							</Button>
						)}
					</div>
				</FieldGroup>
			)}
		</div>
	)
}
