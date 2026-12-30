// Schedule form fields with min-interval-aware preset chips and live cadence preview.
import { useMemo, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { buildSchedulePresets, validateAndPreviewSchedule } from '@/lib/schedules-ui'

/** The picker's value for no workflow; workflow names cannot contain underscores. */
const CHAT_REPLY = '__chat__'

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

export function ScheduleForm({
	nameInputRef,
	name,
	onNameChange,
	workflows,
	workflow,
	onWorkflowChange,
	prompt,
	onPromptChange,
	scheduleExpr,
	onScheduleExprChange,
	timezone,
	onTimezoneChange,
	defaultTimezone,
	minIntervalMinutes,
	maxPerAgent,
	atCapacity,
	editingId,
	saving,
	onSubmit,
	onCancelEdit,
}: {
	nameInputRef: RefObject<HTMLInputElement | null>
	name: string
	onNameChange: (next: string) => void
	workflows: string[]
	workflow: string | null
	onWorkflowChange: (next: string | null) => void
	prompt: string
	onPromptChange: (next: string) => void
	scheduleExpr: string
	onScheduleExprChange: (next: string) => void
	timezone: string
	onTimezoneChange: (next: string) => void
	defaultTimezone: string
	minIntervalMinutes: number
	maxPerAgent: number
	atCapacity: boolean
	editingId: string | null
	saving: boolean
	onSubmit: () => void
	onCancelEdit: () => void
}) {
	const presets = useMemo(() => buildSchedulePresets(minIntervalMinutes), [minIntervalMinutes])
	const scheduleCheck = useMemo(
		() =>
			validateAndPreviewSchedule({
				expression: scheduleExpr,
				minIntervalMinutes,
				timezone: timezone.trim() || defaultTimezone,
			}),
		[scheduleExpr, minIntervalMinutes, timezone, defaultTimezone],
	)
	const normalizedExpr = scheduleExpr.trim().toLowerCase()
	const blockedByCapacity = atCapacity && !editingId
	const canSubmit = Boolean(
		!saving &&
		!blockedByCapacity &&
		!scheduleCheck.error &&
		name.trim() &&
		prompt.trim() &&
		scheduleExpr.trim(),
	)

	return (
		<FieldGroup
			onKeyDown={(e) => {
				// Inside the agent settings form, Enter in an input would save the agent instead.
				if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return
				e.preventDefault()
				if (canSubmit) onSubmit()
			}}
		>
			{blockedByCapacity && (
				<p role="status" className="text-amber-700 text-xs dark:text-amber-400">
					At limit ({maxPerAgent}/{maxPerAgent}) — edit or delete an existing schedule to add
					another.
				</p>
			)}
			<Field>
				<FieldLabel htmlFor="schedule-name">Name</FieldLabel>
				<Input
					ref={nameInputRef}
					id="schedule-name"
					value={name}
					onChange={(e) => onNameChange(e.target.value)}
					placeholder="Morning brief"
				/>
			</Field>
			<ScheduleRunFields
				workflows={workflows}
				workflow={workflow}
				onWorkflowChange={onWorkflowChange}
				prompt={prompt}
				onPromptChange={onPromptChange}
			/>
			<Field data-invalid={Boolean(scheduleCheck.error)}>
				<FieldLabel htmlFor="schedule-expression">Schedule</FieldLabel>
				<div
					className="flex flex-wrap items-center gap-1.5"
					role="group"
					aria-label="Schedule presets"
				>
					{presets.map((preset) => {
						const active = normalizedExpr === preset.expression.toLowerCase()
						return (
							<Button
								key={preset.expression}
								type="button"
								size="xs"
								variant={active ? 'secondary' : 'outline'}
								aria-pressed={active}
								onClick={() => onScheduleExprChange(preset.expression)}
							>
								{preset.label}
							</Button>
						)
					})}
				</div>
				<Input
					id="schedule-expression"
					value={scheduleExpr}
					onChange={(e) => onScheduleExprChange(e.target.value)}
					placeholder="every day at 09:00"
					aria-invalid={Boolean(scheduleCheck.error)}
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
				/>
				{scheduleCheck.error ? (
					<FieldError>{scheduleCheck.error}</FieldError>
				) : scheduleCheck.preview ? (
					<p role="status" className="font-medium text-emerald-700 text-xs dark:text-emerald-400">
						{scheduleCheck.preview}
					</p>
				) : null}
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
					onChange={(e) => onTimezoneChange(e.target.value)}
					placeholder={defaultTimezone}
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
				/>
				{scheduleCheck.usesInlineTimezone && (
					<FieldDescription>
						The schedule expression already specifies a timezone inline, which takes precedence over
						this field.
					</FieldDescription>
				)}
			</Field>
			<div className="flex flex-wrap gap-2">
				<Button type="button" disabled={!canSubmit} onClick={onSubmit}>
					{saving && <Spinner />}
					{editingId ? 'Save schedule' : 'Add schedule'}
				</Button>
				{editingId && (
					<Button type="button" variant="outline" disabled={saving} onClick={onCancelEdit}>
						Cancel
					</Button>
				)}
			</div>
		</FieldGroup>
	)
}
