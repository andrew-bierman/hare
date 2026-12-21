// Scheduled tasks for an agent: cron prompts that fire as gated, metered turns.
// Stored per agent instance (Durable Object); the owner edits them here.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { Suspense, useState } from 'react'
import { toast } from 'sonner'
import { NextRunTime } from '@/components/local-time'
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

export type ScheduleRow = ScheduledTaskRow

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
	const schedules: ScheduleRow[] = query.data ?? []
	const [name, setName] = useState('')
	const [prompt, setPrompt] = useState('')
	const [cron, setCron] = useState('')
	const [timezone, setTimezone] = useState(defaultTimezone)
	const [editingId, setEditingId] = useState<string | null>(null)

	const resetForm = () => {
		setEditingId(null)
		setName('')
		setPrompt('')
		setCron('')
		setTimezone(defaultTimezone)
	}

	const startEdit = (schedule: ScheduleRow) => {
		setEditingId(schedule.id)
		setName(schedule.name)
		setPrompt(schedule.prompt)
		setCron(schedule.cron)
		setTimezone(schedule.timezone)
	}

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: ['hare-chat', hare.agentId, 'listScheduledTasks'] })

	const create = useMutation({
		mutationFn: () =>
			hare.agent.stub.createScheduledTask({
				name,
				prompt,
				cron,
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
			cron?: string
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
	const submitForm = () => {
		if (editingId) {
			update.mutate({
				id: editingId,
				name,
				prompt,
				cron,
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
			) : schedules.length === 0 ? (
				<FieldDescription>No scheduled tasks yet.</FieldDescription>
			) : (
				<ul className="space-y-3">
					{schedules.map((schedule) => (
						<li key={schedule.id} className="rounded-lg border p-3">
							<div className="flex items-center justify-between gap-2">
								<span className="font-medium">{schedule.name}</span>
								<span className="text-sm text-muted-foreground">
									{schedule.enabled ? 'On' : 'Off'} · next:{' '}
									<NextRunTime value={schedule.nextRunAt} />
								</span>
							</div>
							<p className="mt-1 text-sm text-muted-foreground">
								{schedule.cron} · {schedule.timezone}
							</p>
							{schedule.lastError && (
								<p className="mt-1 text-sm text-destructive">
									Last run failed: {schedule.lastError}
								</p>
							)}
							{canEdit && (
								<div className="mt-2 flex gap-2">
									<Button size="sm" variant="outline" onClick={() => startEdit(schedule)}>
										Edit
									</Button>
									<Button
										size="sm"
										variant="outline"
										disabled={update.isPending}
										onClick={() => update.mutate({ id: schedule.id, enabled: !schedule.enabled })}
									>
										{schedule.enabled ? 'Pause' : 'Resume'}
									</Button>
									<Button
										size="sm"
										variant="destructive"
										disabled={remove.isPending}
										onClick={() => remove.mutate(schedule.id)}
									>
										Delete
									</Button>
								</div>
							)}
						</li>
					))}
				</ul>
			)}
			{canEdit && (
				<FieldGroup>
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
						<FieldLabel htmlFor="schedule-cron">Cron expression</FieldLabel>
						<Input
							id="schedule-cron"
							value={cron}
							onChange={(e) => setCron(e.target.value)}
							placeholder="0 8 * * *"
						/>
						<FieldDescription>
							Five fields, evaluated in the schedule&apos;s timezone. Minimum interval:{' '}
							{minIntervalMinutes} minutes. At most {maxPerAgent} schedules per agent.
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="schedule-timezone">Timezone</FieldLabel>
						<Input
							id="schedule-timezone"
							value={timezone}
							onChange={(e) => setTimezone(e.target.value)}
							placeholder={defaultTimezone}
						/>
					</Field>
					<div className="flex gap-2">
						<Button
							disabled={saving || !name.trim() || !prompt.trim() || !cron.trim()}
							onClick={submitForm}
						>
							{saving && <Spinner />}
							{editingId ? 'Save schedule' : 'Add schedule'}
						</Button>
						{editingId && (
							<Button variant="outline" disabled={saving} onClick={resetForm}>
								Cancel
							</Button>
						)}
					</div>
				</FieldGroup>
			)}
		</div>
	)
}
