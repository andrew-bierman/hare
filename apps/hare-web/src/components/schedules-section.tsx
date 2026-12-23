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
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { callQuery, HareAgentProvider, type ScheduledTaskRow, useHareAgent } from '@/lib/hare-chat'

export function SchedulesSection({
	agentId,
	userId,
	enabled,
	canEdit,
	maxPerAgent,
	minIntervalMinutes,
	defaultTimezone,
}: {
	agentId: string
	userId: string
	enabled: boolean
	canEdit: boolean
	/** Effective cap from the definition; shown so the limit is never a surprise. */
	maxPerAgent: number
	minIntervalMinutes: number
	defaultTimezone: string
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
								/>
							</HareAgentProvider>
						</Suspense>
					</ClientOnly>
				</SectionErrorBoundary>
			)}
		</FieldSet>
	)
}

function SchedulesEditor({
	canEdit,
	maxPerAgent,
	minIntervalMinutes,
	defaultTimezone,
}: {
	canEdit: boolean
	maxPerAgent: number
	minIntervalMinutes: number
	defaultTimezone: string
}) {
	const hare = useHareAgent()
	const queryClient = useQueryClient()
	const query = useQuery(callQuery(hare, 'listScheduledTasks'))
	const schedules: ScheduledTaskRow[] = query.data ?? []
	const [name, setName] = useState('')
	const [prompt, setPrompt] = useState('')
	const [scheduleExpr, setScheduleExpr] = useState('')
	const [timezone, setTimezone] = useState(defaultTimezone)
	const [editingId, setEditingId] = useState<string | null>(null)

	const resetForm = () => {
		setEditingId(null)
		setName('')
		setPrompt('')
		setScheduleExpr('')
		setTimezone(defaultTimezone)
	}

	const startEdit = (item: ScheduledTaskRow) => {
		setEditingId(item.id)
		setName(item.name)
		setPrompt(item.prompt)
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
		}) => hare.agent.stub.updateScheduledTask({ ...input }),
		onSuccess: (_data, variables) => {
			if (variables.id === editingId) resetForm()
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
					<Field>
						<FieldLabel htmlFor="schedule-prompt">Prompt</FieldLabel>
						<Textarea
							id="schedule-prompt"
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							placeholder="What should the agent do when this fires?"
						/>
					</Field>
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
