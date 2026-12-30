// Scheduled tasks for an agent: recurring prompts that fire as gated, metered turns.
// Stored per agent instance (Durable Object) via the Agents SDK Scheduler; the owner edits them here.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { CopyPlusIcon, SearchIcon, XIcon } from 'lucide-react'
import { memo, Suspense, useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { NextRunTime } from '@/components/local-time'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { ScheduleForm } from '@/components/schedule-form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldDescription } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { HareAgentProvider, type ScheduledTaskRow, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import {
	duplicatedScheduleName,
	filterSchedules,
	type ScheduleStatusFilter,
	summarizeSchedules,
	workflowChange,
} from '@/lib/schedules-ui'

export { ScheduleRunFields } from '@/components/schedule-form'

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

const ScheduleRow = memo(function ScheduleRow({
	schedule,
	canEdit,
	canDuplicate,
	updating,
	removing,
	onEdit,
	onDuplicate,
	onToggleEnabled,
	onDelete,
}: {
	schedule: ScheduledTaskRow
	canEdit: boolean
	canDuplicate: boolean
	updating: boolean
	removing: boolean
	onEdit: (item: ScheduledTaskRow) => void
	onDuplicate: (item: ScheduledTaskRow) => void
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
			{schedule.prompt.trim() && (
				<p className="mt-1 line-clamp-2 break-words text-muted-foreground/90 text-xs">
					{schedule.prompt}
				</p>
			)}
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
					{canDuplicate && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							aria-label={`Duplicate ${schedule.name}`}
							onClick={() => onDuplicate(schedule)}
						>
							<CopyPlusIcon className="mr-1 size-3.5" />
							Duplicate
						</Button>
					)}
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
	const nameInputRef = useRef<HTMLInputElement>(null)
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

	const summary = useMemo(() => summarizeSchedules(schedules), [schedules])
	const filteredSchedules = useMemo(
		() => filterSchedules(schedules, { search, status: statusFilter }),
		[schedules, search, statusFilter],
	)
	const atCapacity = schedules.length >= maxPerAgent
	const hasActiveFilters = search.trim() !== '' || statusFilter !== 'all'

	const resetForm = useCallback(() => {
		setEditingId(null)
		setName('')
		setPrompt('')
		setWorkflow(null)
		setScheduleExpr('')
		setTimezone(defaultTimezone)
	}, [defaultTimezone])

	const startEdit = useCallback(
		(item: ScheduledTaskRow) => {
			setEditingId(item.id)
			setName(item.name)
			setPrompt(item.prompt)
			setWorkflow(item.workflow ?? null)
			setScheduleExpr(item.schedule)
			setTimezone(item.timezone ?? defaultTimezone)
			nameInputRef.current?.focus()
		},
		[defaultTimezone],
	)

	const startDuplicate = useCallback(
		(item: ScheduledTaskRow) => {
			setEditingId(null)
			setName(duplicatedScheduleName(item.name))
			setPrompt(item.prompt)
			setWorkflow(item.workflow ?? null)
			setScheduleExpr(item.schedule)
			setTimezone(item.timezone ?? defaultTimezone)
			nameInputRef.current?.focus()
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
					<div className="flex flex-wrap items-center gap-1.5 text-xs">
						<Badge variant="secondary" className="tabular-nums">
							{summary.total} / {maxPerAgent} schedules
						</Badge>
						{summary.active > 0 && (
							<Badge variant="outline" className="tabular-nums">
								{summary.active} active
							</Badge>
						)}
						{summary.paused > 0 && (
							<Badge variant="outline" className="text-muted-foreground tabular-nums">
								{summary.paused} paused
							</Badge>
						)}
						{summary.failing > 0 && (
							<Badge
								variant="outline"
								className="border-rose-500/40 text-rose-700 tabular-nums dark:text-rose-300"
							>
								{summary.failing} {summary.failing === 1 ? 'error' : 'errors'}
							</Badge>
						)}
					</div>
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
								className="flex flex-wrap items-center gap-1.5"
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
								{summary.failing > 0 && (
									<Button
										type="button"
										size="xs"
										variant={statusFilter === 'error' ? 'default' : 'outline'}
										aria-pressed={statusFilter === 'error'}
										onClick={() => setStatusFilter('error')}
									>
										Errors ({summary.failing})
									</Button>
								)}
								{hasActiveFilters && (
									<Button
										type="button"
										size="xs"
										variant="ghost"
										onClick={() => {
											setSearch('')
											setStatusFilter('all')
										}}
									>
										<XIcon className="mr-0.5 size-3" />
										Clear
									</Button>
								)}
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
									canDuplicate={!atCapacity}
									updating={update.isPending}
									removing={remove.isPending}
									onEdit={startEdit}
									onDuplicate={startDuplicate}
									onToggleEnabled={handleToggleEnabled}
									onDelete={handleDelete}
								/>
							))}
						</ul>
					)}
				</div>
			)}
			{canEdit && (
				<ScheduleForm
					nameInputRef={nameInputRef}
					name={name}
					onNameChange={setName}
					workflows={workflows}
					workflow={workflow}
					onWorkflowChange={setWorkflow}
					prompt={prompt}
					onPromptChange={setPrompt}
					scheduleExpr={scheduleExpr}
					onScheduleExprChange={setScheduleExpr}
					timezone={timezone}
					onTimezoneChange={setTimezone}
					defaultTimezone={defaultTimezone}
					minIntervalMinutes={minIntervalMinutes}
					maxPerAgent={maxPerAgent}
					atCapacity={atCapacity}
					editingId={editingId}
					saving={saving}
					onSubmit={submitForm}
					onCancelEdit={resetForm}
				/>
			)}
		</div>
	)
}
