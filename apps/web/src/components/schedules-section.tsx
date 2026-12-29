// Scheduled tasks for an agent: recurring prompts that fire as gated, metered turns.
// Stored per agent instance (Durable Object) via the Agents SDK Scheduler; the owner edits them here.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { SearchIcon } from 'lucide-react'
import { memo, Suspense, useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { NextRunTime } from '@/components/local-time'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { LoadError } from '@/components/load-error'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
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
import { HareAgentProvider, type ScheduledTaskRow, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { workflowChange } from '@/lib/schedules-ui'

/** The picker's value for no workflow; workflow names cannot contain underscores. */
const CHAT_REPLY = '__chat__'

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
		<>
			{!enabled ? (
				<FieldDescription>Turn scheduled tasks on and save to manage them.</FieldDescription>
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
		</>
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

type ScheduleStatusFilter = 'all' | 'active' | 'paused'

const ScheduleRow = memo(function ScheduleRow({
	schedule,
	canEdit,
	updating,
	removing,
	onEdit,
	onToggleEnabled,
	onDelete,
}: {
	schedule: ScheduledTaskRow
	canEdit: boolean
	updating: boolean
	removing: boolean
	onEdit: (item: ScheduledTaskRow) => void
	onToggleEnabled: (id: string, enabled: boolean) => void
	onDelete: (id: string) => void
}) {
	return (
		<li className="rounded-lg border p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="min-w-0 break-words font-medium">{schedule.name}</span>
				<span className="text-sm text-muted-foreground">
					{schedule.enabled ? 'On' : 'Off'} · next: <NextRunTime value={schedule.nextRunAt} />
				</span>
			</div>
			<p className="mt-1 break-words text-sm text-muted-foreground">
				{schedule.schedule}
				{schedule.timezone ? ` · ${schedule.timezone}` : ''}
				{schedule.workflow ? ` · workflow: ${schedule.workflow}` : ''}
			</p>
			{schedule.lastError && (
				<p role="alert" className="mt-1 break-words text-sm text-destructive">
					Last run failed: {schedule.lastError}
				</p>
			)}
			{canEdit && (
				<div className="mt-2 flex flex-wrap gap-2">
					<Button type="button" size="sm" variant="outline" onClick={() => onEdit(schedule)}>
						Edit
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={updating}
						onClick={() => onToggleEnabled(schedule.id, !schedule.enabled)}
					>
						{schedule.enabled ? 'Pause' : 'Resume'}
					</Button>
					<ConfirmButton
						label="Delete"
						size="sm"
						title={`Delete ${schedule.name}?`}
						description="It will not run again. This cannot be undone."
						disabled={removing}
						onConfirm={() => onDelete(schedule.id)}
					/>
				</div>
			)}
		</li>
	)
})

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
	const schedules: ScheduledTaskRow[] = useMemo(() => query.data ?? [], [query.data])
	const [search, setSearch] = useState('')
	const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>('all')
	const [name, setName] = useState('')
	const [prompt, setPrompt] = useState('')
	const [workflow, setWorkflow] = useState<string | null>(null)
	const [scheduleExpr, setScheduleExpr] = useState('')
	const [timezone, setTimezone] = useState(defaultTimezone)
	const [editingId, setEditingId] = useState<string | null>(null)

	const filteredSchedules = useMemo(() => {
		const q = search.trim().toLowerCase()
		return schedules.filter((item) => {
			if (statusFilter === 'active' && !item.enabled) return false
			if (statusFilter === 'paused' && item.enabled) return false
			if (!q) return true
			return (
				item.name.toLowerCase().includes(q) ||
				item.prompt.toLowerCase().includes(q) ||
				item.schedule.toLowerCase().includes(q) ||
				(item.timezone?.toLowerCase().includes(q) ?? false) ||
				(item.workflow?.toLowerCase().includes(q) ?? false)
			)
		})
	}, [schedules, search, statusFilter])

	const resetForm = () => {
		setEditingId(null)
		setName('')
		setPrompt('')
		setWorkflow(null)
		setScheduleExpr('')
		setTimezone(defaultTimezone)
	}

	const startEdit = useCallback(
		(item: ScheduledTaskRow) => {
			setEditingId(item.id)
			setName(item.name)
			setPrompt(item.prompt)
			setWorkflow(item.workflow ?? null)
			setScheduleExpr(item.schedule)
			setTimezone(item.timezone ?? defaultTimezone)
		},
		[defaultTimezone],
	)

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

	const handleToggleEnabled = useCallback(
		(id: string, enabled: boolean) => update.mutate({ id, enabled }),
		[update],
	)
	const handleDelete = useCallback((id: string) => remove.mutate(id), [remove])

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
				<LoadError title="Could not load scheduled tasks" query={query} />
			) : schedules.length === 0 ? (
				<FieldDescription>No scheduled tasks yet.</FieldDescription>
			) : (
				<div className="space-y-3">
					{schedules.length > 1 && (
						<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
							<div className="relative max-w-xs flex-1">
								<SearchIcon
									aria-hidden="true"
									className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
								/>
								<Input
									value={search}
									onChange={(e) => setSearch(e.target.value)}
									placeholder="Filter schedules…"
									aria-label="Filter scheduled tasks"
									className="pl-8"
								/>
							</div>
							<div
								className="flex items-center gap-1.5"
								role="group"
								aria-label="Filter schedules by status"
							>
								{(['all', 'active', 'paused'] as const).map((status) => (
									<Button
										key={status}
										type="button"
										size="xs"
										variant={statusFilter === status ? 'default' : 'outline'}
										aria-pressed={statusFilter === status}
										onClick={() => setStatusFilter(status)}
									>
										{status === 'all' ? 'All' : status === 'active' ? 'Active' : 'Paused'}
									</Button>
								))}
							</div>
						</div>
					)}
					{filteredSchedules.length === 0 ? (
						<FieldDescription>No scheduled tasks match this filter.</FieldDescription>
					) : (
						<ul className="space-y-3">
							{filteredSchedules.map((schedule) => (
								<ScheduleRow
									key={schedule.id}
									schedule={schedule}
									canEdit={canEdit}
									updating={update.isPending}
									removing={remove.isPending}
									onEdit={startEdit}
									onToggleEnabled={handleToggleEnabled}
									onDelete={handleDelete}
								/>
							))}
						</ul>
					)}
				</div>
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
